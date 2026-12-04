import { describe, it, expect, vi, afterEach } from 'vitest';
import { ReceiverSink } from '../../apps/web/src/transfer/receiverSink.js';
import { encodeFrame } from '../../apps/web/src/transfer/frame.js';

function createSink(overrides = {}) {
  return new ReceiverSink({
    manifest: {
      files: [{ name: 'note.txt', type: 'text/plain', size: 3 }],
      totalSize: 3,
    },
    ...overrides,
  });
}

describe('ReceiverSink File System Access API failure paths', () => {
  afterEach(() => {
    delete window.showSaveFilePicker;
    vi.restoreAllMocks();
  });

  it('falls back to blob download when the user cancels the save picker', async () => {
    const abortError = new Error('The user aborted a request.');
    abortError.name = 'AbortError';
    window.showSaveFilePicker = vi.fn().mockRejectedValue(abortError);

    const sink = createSink();
    await expect(sink.initFileSystemTarget()).resolves.toBe(false);
    expect(sink.fileHandle).toBeNull();
    expect(sink.writableStream).toBeNull();
  });

  it('falls back to blob download when the picker is denied by permissions policy', async () => {
    const securityError = new Error('Permission denied');
    securityError.name = 'SecurityError';
    window.showSaveFilePicker = vi.fn().mockRejectedValue(securityError);

    const sink = createSink();
    await expect(sink.initFileSystemTarget()).resolves.toBe(false);
    expect(sink.writableStream).toBeNull();
  });

  it('falls back to blob download when createWritable fails', async () => {
    window.showSaveFilePicker = vi.fn().mockResolvedValue({
      createWritable: vi.fn().mockRejectedValue(new Error('disk unavailable')),
    });

    const sink = createSink();
    await expect(sink.initFileSystemTarget()).resolves.toBe(false);
    expect(sink.fileHandle).toBeNull();
    expect(sink.writableStream).toBeNull();
  });

  it('reports write failures from the file handle', async () => {
    const onError = vi.fn();
    const sink = createSink({ onError });
    sink.writableStream = {
      write: vi.fn().mockRejectedValue(new Error('disk full')),
      close: vi.fn().mockResolvedValue(),
      abort: vi.fn(),
    };
    sink.pendingWriteBatch = [new Uint8Array([1])];
    sink.pendingWriteBytes = 1;

    sink.flushWriteBatch();
    await sink.writeQueue;

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'disk full' }));
  });

  it('downloads through the blob fallback when showSaveFilePicker is unavailable', async () => {
    const onComplete = vi.fn();
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    try {
      const sink = createSink({ onComplete });
      await sink.handleFrameData(encodeFrame(new TextEncoder().encode('abc'), 0, true));

      expect(clickSpy).toHaveBeenCalled();
      expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({
        filename: 'note.txt',
        totalBytes: 3,
        blob: expect.any(Blob),
      }));
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
    }
  });
});
