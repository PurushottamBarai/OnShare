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

  it('cancels the transfer when the user cancels the save picker', async () => {
    const abortError = new Error('The user aborted a request.');
    abortError.name = 'AbortError';
    window.showSaveFilePicker = vi.fn().mockRejectedValue(abortError);

    const sink = createSink();
    await expect(sink.initFileSystemTarget()).rejects.toBe(abortError);
    expect(sink.isCancelled).toBe(true);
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

  it('reports disk errors when createWritable fails', async () => {
    window.showSaveFilePicker = vi.fn().mockResolvedValue({
      createWritable: vi.fn().mockRejectedValue(new Error('disk unavailable')),
    });

    const sink = createSink();
    await expect(sink.initFileSystemTarget()).rejects.toThrow('disk unavailable');
    expect(sink.fileHandle).toBeNull();
    expect(sink.writableStream).toBeNull();
  });

  it('rejects a large in-memory fallback before accepting any data', async () => {
    const size = 129 * 1024 * 1024;
    const sink = createSink({ manifest: { files: [{ size }], totalSize: size } });
    await expect(sink.initFileSystemTarget()).rejects.toThrow(/directly to disk/);
  });

  it.each(['write', 'close'])('never confirms after %s failure', async method => {
    const controlChannel = { readyState: 'open', send: vi.fn() };
    const onComplete = vi.fn();
    const onError = vi.fn();
    const sink = createSink({ controlChannel, onComplete, onError });
    const stream = { write: vi.fn(), close: vi.fn(), abort: vi.fn() };
    stream[method].mockRejectedValue(new Error('disk error'));
    sink.writableStream = stream;
    await sink.handleFrameData(encodeFrame(new Uint8Array(3), 0, true));
    expect(onError).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(controlChannel.send).not.toHaveBeenCalledWith(expect.stringContaining('complete'));
  });

  it.each([[1, 3, true], [0, 2, true], [0, 4, true], [0, 3, false]])('rejects invalid frames %s %s %s', async (offset, size, final) => {
    const sink = createSink();
    await sink.handleFrameData(encodeFrame(new Uint8Array(size), offset, final));
    expect(sink.isCancelled).toBe(true);
    expect(sink.isCompleted).toBe(false);
  });

  it('aborts pending writes on cancellation without sending a late receipt', async () => {
    const controlChannel = { readyState: 'open', send: vi.fn() };
    const sink = createSink({ controlChannel });
    let release;
    const stream = { write: () => new Promise(resolve => { release = resolve; }), abort: vi.fn(), close: vi.fn() };
    sink.writableStream = stream;
    const done = sink.handleFrameData(encodeFrame(new Uint8Array(3), 0, true));
    await Promise.resolve();
    sink.cancel(false);
    release();
    await done;
    expect(stream.abort).toHaveBeenCalledOnce();
    expect(stream.close).not.toHaveBeenCalled();
    expect(controlChannel.send).not.toHaveBeenCalled();
  });

  it('acknowledges disk bytes only after the batch resolves', async () => {
    const size = 1024 * 1024;
    let release;
    const controlChannel = { readyState: 'open', send: vi.fn() };
    const sink = createSink({ manifest: { files: [{ size }], totalSize: size }, controlChannel });
    sink.writableStream = { write: () => new Promise(resolve => { release = resolve; }), close: vi.fn() };
    const done = sink.handleFrameData(encodeFrame(new Uint8Array(size), 0, true));
    await Promise.resolve();
    expect(controlChannel.send).not.toHaveBeenCalled();
    release();
    await done;
    expect(controlChannel.send.mock.calls.map(([raw]) => JSON.parse(raw).type)).toEqual(['progress', 'complete']);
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
