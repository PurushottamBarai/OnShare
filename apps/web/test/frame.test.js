import { describe, it, expect } from 'vitest';
import { encodeFrame, decodeFrame, FRAME_HEADER_SIZE, FLAG_FINAL_FRAME } from '../src/transfer/frame.js';

describe('Binary Data Frames (TRD 7.3)', () => {
  it('compresses only for capable peers and validates the expanded length', () => {
    const data = new Uint8Array(65536).fill(98);
    expect(encodeFrame(data).byteLength).toBe(65536 + FRAME_HEADER_SIZE);
    const packed = encodeFrame(data, 70000, true, true);
    expect(packed.length).toBeLessThan(1000);
    const decoded = decodeFrame(packed);
    expect(decoded.isFinal).toBe(true);
    expect(decoded.offset).toBe(70000);
    expect(decoded.payload.length).toBe(data.length);
    expect(decoded.payload.every(value => value === 98)).toBe(true);
    packed[1] = 127;
    expect(() => decodeFrame(packed)).toThrow();
  });

  it('keeps high-entropy frames in their original format', () => {
    const data = crypto.getRandomValues(new Uint8Array(16384));
    const frame = encodeFrame(data, 0, false, true);
    expect(frame[0]).toBe(0);
    expect(decodeFrame(frame).payload.every((byte, i) => byte === data[i])).toBe(true);
  });

  it('encodes and decodes a normal frame', () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    const frame = encodeFrame(data, 1024, false);

    expect(frame.byteLength).toBe(FRAME_HEADER_SIZE + data.byteLength);

    const decoded = decodeFrame(frame);
    expect(decoded.isFinal).toBe(false);
    expect(decoded.flags).toBe(0);
    expect(decoded.offset).toBe(1024);
    expect(Array.from(decoded.payload)).toEqual([1, 2, 3, 4, 5]);
  });

  it('encodes and decodes a final frame with flag', () => {
    const data = new Uint8Array([99, 100]);
    const frame = encodeFrame(data, 2048, true);

    const decoded = decodeFrame(frame);
    expect(decoded.isFinal).toBe(true);
    expect(decoded.flags & FLAG_FINAL_FRAME).toBe(FLAG_FINAL_FRAME);
    expect(decoded.offset).toBe(2048);
    expect(Array.from(decoded.payload)).toEqual([99, 100]);
  });

  it('handles empty payload (zero-byte file or final zero-byte chunk)', () => {
    const frame = encodeFrame(new Uint8Array(0), 0, true);
    expect(frame.byteLength).toBe(FRAME_HEADER_SIZE);

    const decoded = decodeFrame(frame);
    expect(decoded.isFinal).toBe(true);
    expect(decoded.offset).toBe(0);
    expect(decoded.payload.byteLength).toBe(0);
  });

  it('throws on malformed frame less than 12 bytes', () => {
    expect(() => decodeFrame(new Uint8Array(5))).toThrow(/Frame too small/);
  });
});
