import { Writable } from 'node:stream';
import { SyncRequestType } from 'src/enum';
import { SyncService } from 'src/services/sync.service';
import { AuthFactory } from 'test/factories/auth.factory';
import { newUuid } from 'test/small.factory';
import { newTestService, ServiceMocks, wait } from 'test/utils';

/**
 * A response that keeps everything it is given queued, so that `write` reports a full buffer and the
 * queued chunks are only handed over when the test asks for it.
 */
class BlockedResponse extends Writable {
  private callbacks: Array<() => void> = [];

  constructor() {
    super({ highWaterMark: 1 });
    // destroying a response fails its queued writes, which would otherwise be an unhandled error
    this.on('error', () => {});
  }

  // determined by Writable interface
  // eslint-disable-next-line unicorn/prefer-private-class-fields
  _write(chunk: any, encoding: BufferEncoding, callback: () => void) {
    this.callbacks.push(callback);
  }

  flush() {
    const callbacks = this.callbacks;
    this.callbacks = [];
    for (const callback of callbacks) {
      callback();
    }
  }
}

const setupOcrStream = (mocks: ServiceMocks, count: number) => {
  const auth = AuthFactory.from().session().build();
  const response = new BlockedResponse();
  const state = { sent: 0, isReleased: false };

  const upserts = (async function* () {
    try {
      for (let i = 0; i < count; i++) {
        state.sent++;
        // eslint-disable-next-line unicorn/no-useless-promise-resolve-reject
        yield await Promise.resolve({ updateId: newUuid(), id: newUuid(), assetId: newUuid(), text: 'text' });
      }
    } finally {
      state.isReleased = true;
    }
  })();

  mocks.session.isPendingSyncReset.mockResolvedValue(false);
  mocks.syncCheckpoint.getAll.mockResolvedValue([]);
  mocks.syncCheckpoint.getNow.mockResolvedValue({ nowId: newUuid() });
  mocks.sync.assetOcr = {
    getDeletes: vi.fn(() => (async function* () {})()),
    getUpserts: vi.fn(() => upserts),
  } as any;

  return { auth, response, state };
};

describe(SyncService.name, () => {
  let sut: SyncService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(SyncService));
  });

  describe('stream', () => {
    it('should wait for the response to drain before reading more rows', async () => {
      const { auth, response, state } = setupOcrStream(mocks, 10);

      const stream = sut.stream(auth, response, { types: [SyncRequestType.AssetOcrV1] });

      await wait(10);
      expect(state.sent).toBe(1);

      response.flush();

      await wait(10);
      expect(state.sent).toBe(2);

      response.destroy();
      await expect(stream).resolves.toBeUndefined();
    });

    it('should stop the handler and release the query when the client disconnects', async () => {
      const { auth, response, state } = setupOcrStream(mocks, 10);

      const stream = sut.stream(auth, response, { types: [SyncRequestType.AssetOcrV1] });

      await wait(10);
      expect(state.isReleased).toBe(false);

      response.destroy();

      await expect(stream).resolves.toBeUndefined();
      expect(state.sent).toBe(1);
      expect(state.isReleased).toBe(true);
      expect(response.writableEnded).toBe(false);
    });
  });
});
