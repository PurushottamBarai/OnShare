import { describe, it, expect, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { SenderPipeline, wireSize } from '../../apps/web/src/transfer/senderPipeline.js';
import { decodeFrame, DEFAULT_CHUNK_SIZE } from '../../apps/web/src/transfer/frame.js';

function createLargeFile(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    bytes[i] = i % 251;
  }
  return {
    name: 'large-stress.bin',
    size,
    slice(start, end) {
      return {
        arrayBuffer: async () => bytes.slice(start, end).buffer,
      };
    },
  };
}

describe('SenderPipeline large-file stress', () => {
  it('preserves every file when generated, sanitized and case-insensitive ZIP names collide', async () => {
    const files = ['a.txt', 'a.txt', 'a (1).txt', 'A.TXT', 'a?.txt', 'a*.txt'].map(
      (name, i) => ({ ...createLargeFile(i + 1), name })
    );
    const chunks = [];
    const dataChannel = { bufferedAmount: 0, send: frame => chunks.push(decodeFrame(frame).payload) };
    const pipeline = new SenderPipeline({ files, dataChannel });
    await pipeline.streamMultiFileZip(files);
    const archive = new Uint8Array(chunks.flatMap(chunk => [...chunk]));
    expect(archive.length).toBe(wireSize(files));
    const entries = unzipSync(archive);
    expect(new Set(Object.keys(entries).map(name => name.toLowerCase())).size).toBe(files.length);
    expect(Object.values(entries).map(entry => entry.length)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('waits for a matching completion and accounts for ZIP names and overhead', async () => {
    const files = [createLargeFile(0), createLargeFile(77)];
    const controlChannel = new EventTarget();
    const dataChannel = { send: vi.fn(), bufferedAmount: 0 };
    const onComplete = vi.fn();
    const pipeline = new SenderPipeline({ files, controlChannel, dataChannel, transferId: 'new', onComplete });
    const done = pipeline.start();
    await vi.waitFor(() => expect(pipeline.finalQueued).toBe(true));
    const bytes = dataChannel.send.mock.calls.reduce((n, [frame]) => n + decodeFrame(frame).payload.length, 0);
    expect(bytes).toBe(wireSize(files));
    expect(bytes).toBeGreaterThan(77);
    const ack = transferId => controlChannel.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'complete', transferId, bytes }),
    }));
    ack('old');
    expect(pipeline.confirmed).toBeFalsy();
    expect(onComplete).not.toHaveBeenCalled();
    ack('new');
    await done;
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('bounds ZIP production on slow storage and unblocks on cancellation', async () => {
    const files = [createLargeFile(6000000), createLargeFile(2)];
    const read = vi.spyOn(files[0], 'slice');
    const pipeline = new SenderPipeline({ files, controlChannel: new EventTarget(), dataChannel: { send: vi.fn(), bufferedAmount: 0 } });
    const done = pipeline.start();
    await vi.waitFor(() => expect(pipeline.notifyAckReceived).toBeTruthy());
    expect(pipeline.totalBytesSent).toBeLessThanOrEqual(4194304);
    expect(read.mock.calls.length).toBeLessThanOrEqual(65);
    pipeline.cancel();
    await done;
    expect(pipeline.finalQueued).toBe(false);
  });

  it('propagates ZIP input errors without waiting for more chunks', async () => {
    const file = createLargeFile(4);
    file.slice = () => { throw new Error('read failed'); };
    const onError = vi.fn();
    const pipeline = new SenderPipeline({ files: [file, file], controlChannel: new EventTarget(), dataChannel: { send: vi.fn() }, onError });
    await pipeline.start();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'read failed' }));
  });

  it('streams many chunks with contiguous offsets and exactly one final frame', async () => {
    const size = (8 * 1024 * 1024) + 123;
    const file = createLargeFile(size);
    const frames = [];
    const controlChannel = new EventTarget();
    const dataChannel = {
      readyState: 'open',
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      send: vi.fn(frame => {
        frames.push(frame);
        const { offset, payload, isFinal } = decodeFrame(frame);
        const bytesReceived = offset + payload.length;
        const msg = isFinal ? { type: 'complete', bytes: bytesReceived, delivery: 'saved' } : { type: 'progress', bytesReceived };
        controlChannel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
      }),
    };
    const onComplete = vi.fn();

    const pipeline = new SenderPipeline({
      dataChannel,
      controlChannel,
      files: [file],
      onComplete,
    });

    await pipeline.start();

    expect(frames).toHaveLength(Math.ceil(size / DEFAULT_CHUNK_SIZE));

    let expectedOffset = 0;
    let finalFrames = 0;
    for (const frame of frames) {
      const decoded = decodeFrame(frame);
      expect(decoded.offset).toBe(expectedOffset);
      if (decoded.isFinal) finalFrames += 1;
      expectedOffset += decoded.payload.byteLength;
    }

    expect(expectedOffset).toBe(size);
    expect(finalFrames).toBe(1);
    expect(decodeFrame(frames[frames.length - 1]).isFinal).toBe(true);
    expect(onComplete).toHaveBeenCalledWith({ totalBytes: size, delivery: 'saved' });
  });
});
