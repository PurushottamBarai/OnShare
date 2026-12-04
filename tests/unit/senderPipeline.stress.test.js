import { describe, it, expect, vi } from 'vitest';
import { SenderPipeline } from '../../apps/web/src/transfer/senderPipeline.js';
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
  it('streams many chunks with contiguous offsets and exactly one final frame', async () => {
    const size = (8 * 1024 * 1024) + 123;
    const file = createLargeFile(size);
    const frames = [];
    const dataChannel = {
      readyState: 'open',
      bufferedAmount: 0,
      bufferedAmountLowThreshold: 0,
      send: vi.fn((frame) => frames.push(frame)),
    };
    const onComplete = vi.fn();

    const pipeline = new SenderPipeline({
      dataChannel,
      controlChannel: null,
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
    expect(onComplete).toHaveBeenCalledWith({ totalBytes: size });
  });
});
