import { faker } from '@faker-js/faker';
import { expect, test } from '@playwright/test';
import {
  Changes,
  createDefaultTimelineConfig,
  generateTimelineData,
  TimelineAssetConfig,
  TimelineData,
  toAssetResponseDto,
} from 'src/ui/generators/timeline';
import { setupBaseMockApiRoutes } from 'src/ui/mock-network/base-network';
import {
  pageRoutePromise,
  setupTimelineMockApiRoutes,
  TimelineTestContext,
} from 'src/ui/mock-network/timeline-network';
import { assetViewerUtils, thumbnailUtils } from '../timeline/utils';

const searchQuery = encodeURIComponent(JSON.stringify({ originalFileName: 'test' }));
const searchResultsUrl = `/search?query=${searchQuery}`;
const buildSearchUrl = (assetId: string) => `/search/photos/${assetId}?query=${searchQuery}`;

test.describe.configure({ mode: 'parallel' });
test.describe('search gallery-viewer', () => {
  let adminUserId: string;
  let timelineRestData: TimelineData;
  const assets: TimelineAssetConfig[] = [];
  const testContext = new TimelineTestContext();
  const changes: Changes = {
    albumAdditions: [],
    assetDeletions: [],
    assetArchivals: [],
    assetFavorites: [],
  };

  test.beforeAll(async () => {
    test.fail(
      process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS !== '1',
      'This test requires env var: PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1',
    );
    adminUserId = faker.string.uuid();
    testContext.adminId = adminUserId;
    timelineRestData = generateTimelineData({ ...createDefaultTimelineConfig(), ownerId: adminUserId });
    for (const timeBucket of timelineRestData.buckets.values()) {
      assets.push(...timeBucket);
    }
  });

  test.beforeEach(async ({ context }) => {
    await setupBaseMockApiRoutes(context, adminUserId);
    await setupTimelineMockApiRoutes(context, timelineRestData, changes, testContext);

    await context.route('**/api/search/metadata', async (route, request) => {
      if (request.method() === 'POST') {
        const searchAssets = assets
          .slice(0, 5)
          .filter((asset) => !changes.assetDeletions.includes(asset.id))
          .map((asset) => toAssetResponseDto(asset));
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          json: {
            albums: { total: 0, count: 0, items: [], facets: [] },
            assets: {
              total: searchAssets.length,
              count: searchAssets.length,
              items: searchAssets,
              facets: [],
              nextPage: null,
            },
          },
        });
      }
      await route.fallback();
    });
  });

  test.afterEach(() => {
    testContext.slowBucket = false;
    changes.albumAdditions = [];
    changes.assetDeletions = [];
    changes.assetArchivals = [];
    changes.assetFavorites = [];
  });

  test.describe('/search/photos/:id', () => {
    test('Deleting a photo advances to the next photo', async ({ page }) => {
      const asset = assets[0];
      await page.goto(buildSearchUrl(asset.id));
      await assetViewerUtils.waitForViewerLoad(page, asset);
      await page.getByLabel('Delete').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[1]);
    });

    test('Deleting two photos in a row advances to the next photo each time', async ({ page }) => {
      const asset = assets[0];
      await page.goto(buildSearchUrl(asset.id));
      await assetViewerUtils.waitForViewerLoad(page, asset);
      await page.getByLabel('Delete').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[1]);
      await page.getByLabel('Delete').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[2]);
    });

    test('Navigating backward then deleting advances to the next photo', async ({ page }) => {
      const asset = assets[1];
      await page.goto(buildSearchUrl(asset.id));
      await assetViewerUtils.waitForViewerLoad(page, asset);
      await page.getByLabel('View previous asset').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[0]);
      await page.getByLabel('View next asset').click();
      await assetViewerUtils.waitForViewerLoad(page, asset);
      await page.getByLabel('Delete').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[2]);
    });

    test('Deleting the last photo advances to the previous photo', async ({ page }) => {
      const lastAsset = assets[4];
      await page.goto(buildSearchUrl(lastAsset.id));
      await assetViewerUtils.waitForViewerLoad(page, lastAsset);
      await expect(page.getByLabel('View next asset')).toHaveCount(0);
      await page.getByLabel('Delete').click();
      await assetViewerUtils.waitForViewerLoad(page, assets[3]);
      await expect(page.getByLabel('View previous asset')).toBeVisible();
    });
  });

  test.describe('/search', () => {
    test('Photos deleted with the Delete key stay deleted when the result list changes', async ({ page }) => {
      const [keyboardDeleted, menuDeleted, remaining] = assets;
      await page.goto(searchResultsUrl);
      await expect.poll(() => thumbnailUtils.locator(page).count()).toBe(5);

      const deleteRequest = pageRoutePromise(page, '**/api/assets', async (route, request) => {
        const requestJson = request.postDataJSON();
        changes.assetDeletions.push(...requestJson.ids);
        await route.fulfill({ status: 204 });
      });

      await thumbnailUtils.withAssetId(page, keyboardDeleted.id).hover();
      await thumbnailUtils.selectButton(page, keyboardDeleted.id).click();
      await page.keyboard.press('Delete');
      await expect(deleteRequest).resolves.toEqual({ force: false, ids: [keyboardDeleted.id] });
      await expect(thumbnailUtils.withAssetId(page, keyboardDeleted.id)).toHaveCount(0);

      // deleting from the selection bar rebuilds the result list, which must not resurrect the previous deletion
      await thumbnailUtils.withAssetId(page, menuDeleted.id).hover();
      await thumbnailUtils.selectButton(page, menuDeleted.id).click();
      await page.getByLabel('Menu').click();
      await page.getByRole('menuitem').getByText('Delete').click();

      await expect(thumbnailUtils.withAssetId(page, menuDeleted.id)).toHaveCount(0);
      await expect(thumbnailUtils.withAssetId(page, keyboardDeleted.id)).toHaveCount(0);
      await expect(thumbnailUtils.withAssetId(page, remaining.id)).toHaveCount(1);
      await expect.poll(() => thumbnailUtils.locator(page).count()).toBe(3);
    });
  });
});
