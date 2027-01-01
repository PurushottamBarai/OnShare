import { APP_CONFIG } from '../config.js';
import { deflateSync, inflateSync } from 'fflate';

export const FRAME_HEADER_SIZE = 12;
export const DEFAULT_CHUNK_SIZE = APP_CONFIG.transfer.chunkSize;
export const FLAG_FINAL_FRAME = 0x01;
const FLAG_DEFLATE = 0x02;
const MAX_DEFLATE_BLOCK = 65536;

// A sample containing nearly every byte value is usually compressed media.
// Skip the compressor on these blocks, including mixed-content ZIP transfers.
function worthCompressing(bytes) {
  if (bytes.length < 2048 || bytes.length > MAX_DEFLATE_BLOCK) return false;
  const seen = new Uint8Array(256);
  let distinct = 0;
  for (let i = 0; i < 2048; i++) {
    const value = bytes[i];
    if (!seen[value]) {
      if (++distinct >= 250) return false;
      seen[value] = 1;
    }
  }
  return true;
}

export function encodeFrame(payload, offset = 0, isFinal = false, allowDeflate = false) {
  const originalLength = payload?.length;
  let flags = isFinal ? FLAG_FINAL_FRAME : 0;
  if (allowDeflate && payload && worthCompressing(payload)) {
    const compressed = deflateSync(payload, { level: 1 });
    if (compressed.length <= originalLength * 0.9) {
      payload = compressed;
      flags |= FLAG_DEFLATE;
    }
  }
  const payloadLength = payload ? payload.byteLength : 0;
  const frame = new Uint8Array(FRAME_HEADER_SIZE + payloadLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);

  view.setUint8(0, flags);
  // Reserved header bytes carry the original length minus one (up to 64 KiB).
  if (flags & FLAG_DEFLATE) view.setUint16(1, originalLength - 1);

  view.setBigUint64(4, BigInt(offset), false);

  if (payload && payloadLength > 0) {
    frame.set(payload, FRAME_HEADER_SIZE);
  }

  return frame;
}

export function decodeFrame(buffer) {
  const uint8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (uint8.byteLength < FRAME_HEADER_SIZE) {
    throw new Error(`Frame too small: ${uint8.byteLength} bytes (minimum ${FRAME_HEADER_SIZE})`);
  }

  const view = new DataView(uint8.buffer, uint8.byteOffset, FRAME_HEADER_SIZE);
  const flags = view.getUint8(0);
  if (flags & ~(FLAG_FINAL_FRAME | FLAG_DEFLATE)) throw new Error('Unknown frame flags');
  const isFinal = (flags & FLAG_FINAL_FRAME) === FLAG_FINAL_FRAME;
  const offsetBigInt = view.getBigUint64(4, false);

  let payload = uint8.subarray(FRAME_HEADER_SIZE);
  if (flags & FLAG_DEFLATE) {
    const length = view.getUint16(1) + 1;
    if (!payload.length || payload.length >= length) throw new Error('Invalid compressed frame');
    // The extra byte detects expansion beyond the declared length.
    payload = inflateSync(payload, { out: new Uint8Array(length + 1) });
    if (payload.length !== length) throw new Error('Invalid decompressed frame length');
  }

  return {
    flags,
    isFinal,
    offset: Number(offsetBigInt),
    payload,
  };
}
