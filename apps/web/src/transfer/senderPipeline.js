import { Zip, ZipPassThrough } from 'fflate';
import { encodeFrame, DEFAULT_CHUNK_SIZE } from './frame.js';
import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('SenderPipeline');
const { transfer } = APP_CONFIG;

export function generateZipFilename(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const YYYY = d.getFullYear();
  const MM = pad(d.getMonth() + 1);
  const DD = pad(d.getDate());
  const HH = pad(d.getHours());
  const mm = pad(d.getMinutes());
  return `OnShare-${YYYY}${MM}${DD}-${HH}${mm}.zip`;
}

export function sanitizeFilename(name) {
  let clean = (name || 'file').replace(/[\\/:*?"<>|]/g, '_').split('').filter(ch => ch.charCodeAt(0) >= 32).join('').trim();
  if (!clean) clean = 'file';
  return clean;
}

function deduplicateFilenames(files) {
  const used = new Set();
  const nextSuffix = new Map();
  const key = name => name.normalize('NFC').toLowerCase();
  return files.map(file => {
    const clean = sanitizeFilename(file.name);
    const lastDot = clean.lastIndexOf('.');
    const base = lastDot > 0 ? clean.slice(0, lastDot) : clean;
    const ext = lastDot > 0 ? clean.slice(lastDot) : '';

    let candidate = clean;
    const original = key(clean);
    let count = nextSuffix.get(original) || 1;
    while (used.has(key(candidate))) {
      candidate = `${base} (${count++})${ext}`;
    }
    used.add(key(candidate));
    nextSuffix.set(original, count);
    return {
      file,
      sanitizedName: candidate,
    };
  });
}

// fflate store mode emits local headers, data descriptors and central records.
// Each UTF-8 filename occurs in both headers. The archive ends with a 22-byte EOCD.
export function wireSize(files) {
  if (files.length < 2) return files[0]?.size ?? 0;
  const encoder = new TextEncoder();
  return deduplicateFilenames(files).reduce((sum, { file, sanitizedName }) =>
    sum + file.size + 30 + 16 + 46 + 2 * encoder.encode(sanitizedName).length, 22);
}

export class SenderPipeline {
  constructor({ dataChannel, controlChannel, files, transferId, onProgress, onComplete, onError }) {
    this.dataChannel = dataChannel;
    this.controlChannel = controlChannel;
    this.files = Object.freeze([...(files || [])]);
    this.transferId = transferId;
    this.onProgress = onProgress;
    this.onComplete = onComplete;
    this.onError = onError;

    this.isCancelled = false;
    this.totalBytesSent = 0;
    this.totalBytesTarget = wireSize(this.files);
    this.startTime = null;

    this.receiverAcknowledgedBytes = 0;
    this.notifyAckReceived = null;

    this.lastProgressReportTime = 0;
    this.PROGRESS_THROTTLE_MS = transfer.progressThrottleMs;

    if (this.controlChannel) {
      this.handleControlMessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.transferId !== this.transferId) return;
          if (msg.type === 'progress' && Number.isSafeInteger(msg.bytesReceived) &&
              msg.bytesReceived > this.receiverAcknowledgedBytes && msg.bytesReceived <= this.totalBytesSent) {
            this.receiverAcknowledgedBytes = msg.bytesReceived;
            this.notifyAckReceived?.();
          } else if (msg.type === 'complete' && this.finalQueued && msg.bytes === this.totalBytesTarget) {
            this.delivery = msg.delivery;
            this.confirmed = true;
            this.notifyAckReceived?.();
            if (this.controlChannel.readyState === 'open') {
              this.controlChannel.send(JSON.stringify({ type: 'complete_ack', transferId: this.transferId }));
            }
          }
        } catch (err) {
          log.warn('Failed to parse transfer control message', err);
        }
      };
      this.controlChannel.addEventListener('message', this.handleControlMessage);
    }

    if (this.dataChannel) {
      this.dataChannel.bufferedAmountLowThreshold = transfer.bufferLowWaterMark;
    }
  }

  async waitForAck(predicate) {
    while (!this.isCancelled && !predicate()) {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Receiver acknowledgement timed out')), transfer.acknowledgementTimeoutMs);
        this.notifyAckReceived = () => {
          clearTimeout(timeout);
          this.notifyAckReceived = null;
          resolve();
        };
      });
    }
  }

  cancel(notify = true, reason = 'cancelled') {
    if (this.isCancelled || this.confirmed) return;
    this.isCancelled = true;
    if (this.notifyAckReceived) {
      this.notifyAckReceived();
      this.notifyAckReceived = null;
    }
    if (this.controlChannel) {
      if (this.handleControlMessage) {
        this.controlChannel.removeEventListener('message', this.handleControlMessage);
      }
      if (notify && this.controlChannel.readyState === 'open') {
        try {
          this.controlChannel.send(JSON.stringify({ type: 'cancel', transferId: this.transferId, reason }));
        } catch (err) {
          log.warn('Failed to notify receiver of cancellation', err);
        }
      }
    }
  }

  async waitForBufferDrain() {
    const lowWaterMark = transfer.bufferLowWaterMark;
    if (!this.dataChannel || this.dataChannel.bufferedAmount <= lowWaterMark) return;
    return new Promise((resolve) => {
      let resolved = false;
      let timer = null;

      const cleanup = () => {
        if (resolved) return;
        resolved = true;
        if (timer) clearInterval(timer);
        this.dataChannel?.removeEventListener('bufferedamountlow', onLow);
        resolve();
      };

      const onLow = () => cleanup();

      this.dataChannel.addEventListener('bufferedamountlow', onLow);

      timer = setInterval(() => {
        if (
          !this.dataChannel ||
          this.dataChannel.readyState !== 'open' ||
          this.dataChannel.bufferedAmount <= lowWaterMark ||
          this.isCancelled
        ) {
          cleanup();
        }
      }, transfer.bufferDrainPollMs);
    });
  }

  async sendFrame(payload, offset, isFinal) {
    if (this.isCancelled) throw new Error('Transfer cancelled');

    const next = offset + payload.byteLength;
    if (offset !== this.totalBytesSent || next > this.totalBytesTarget || isFinal !== (next === this.totalBytesTarget)) {
      throw new Error('Unexpected outgoing frame length');
    }
    await this.waitForAck(() => next - this.receiverAcknowledgedBytes <= transfer.maxUnacknowledgedBytes);
    if (this.dataChannel.bufferedAmount > transfer.bufferHighWaterMark) {
      await this.waitForBufferDrain();
    }

    if (this.isCancelled) throw new Error('Transfer cancelled');

    const frame = encodeFrame(payload, offset, isFinal);
    this.totalBytesSent = next;
    this.finalQueued = isFinal;
    this.dataChannel.send(frame);
    this.reportProgress(isFinal);
  }

  reportProgress(force = false) {
    const now = performance.now();
    if (!force && this.lastProgressReportTime && (now - this.lastProgressReportTime < this.PROGRESS_THROTTLE_MS)) {
      return;
    }
    this.lastProgressReportTime = now;

    if (!this.startTime) this.startTime = Date.now();
    const elapsedSec = (Date.now() - this.startTime) / 1000;
    const speedBps = elapsedSec > 0 ? this.totalBytesSent / elapsedSec : 0;
    const target = this.totalBytesTarget || this.totalBytesSent || 1;
    const percent = this.confirmed ? 100 : Math.min(99, Math.round((this.totalBytesSent / target) * 100));
    const remainingBytes = Math.max(0, target - this.totalBytesSent);
    const timeRemainingSec = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : 0;

    if (this.onProgress) {
      this.onProgress({
        bytesSent: this.totalBytesSent,
        totalSize: target,
        percent,
        speedBps,
        timeRemainingSec,
      });
    }
  }

  async start() {
    this.startTime = Date.now();
    try {
      if (!this.controlChannel) throw new Error('Missing acknowledgement channel');
      if (this.files.length === 1) {
        await this.streamSingleFile(this.files[0]);
      } else if (this.files.length > 1) {
        await this.streamMultiFileZip(this.files);
      } else {
        await this.sendFrame(new Uint8Array(0), 0, true);
      }

      if (!this.isCancelled && !this.finalQueued) throw new Error('Incomplete file stream');
      await this.waitForAck(() => this.confirmed);
      if (!this.isCancelled) {
        this.reportProgress(true);
        if (this.onComplete) {
          this.onComplete({ totalBytes: this.totalBytesSent, delivery: this.delivery });
        }
      }
    } catch (err) {
      if (!this.isCancelled) {
        log.error('File transfer pipeline failed', err);
      }
      if (!this.isCancelled) {
        this.cancel(true, 'failed');
        this.onError?.(err);
      }
    } finally {
      this.controlChannel?.removeEventListener('message', this.handleControlMessage);
    }
  }

  async streamSingleFile(file) {
    const fileSize = file.size;

    if (fileSize === 0) {
      await this.sendFrame(new Uint8Array(0), 0, true);
      return;
    }

    let fileOffset = 0;

    while (fileOffset < fileSize) {
      if (this.isCancelled) return;
      const blockEnd = Math.min(fileOffset + transfer.blockReadSize, fileSize);
      const slice = file.slice(fileOffset, blockEnd);
      const buffer = await slice.arrayBuffer();
      if (buffer.byteLength !== blockEnd - fileOffset) throw new Error('Incomplete file read');
      const blockBytes = new Uint8Array(buffer);

      let innerOffset = 0;
      while (innerOffset < blockBytes.byteLength) {
        if (this.isCancelled) return;
        const chunkEnd = Math.min(innerOffset + DEFAULT_CHUNK_SIZE, blockBytes.byteLength);
        const chunkPayload = blockBytes.subarray(innerOffset, chunkEnd);
        const isFinal = (fileOffset + chunkEnd) >= fileSize;

        await this.sendFrame(chunkPayload, fileOffset + innerOffset, isFinal);
        innerOffset = chunkEnd;
      }
      fileOffset = blockEnd;
    }
  }

  async streamMultiFileZip(files) {
    // ZipPassThrough emits synchronously. Drain every push before reading more
    // input, so a blocked channel cannot leave an independent producer running.
    const output = [];
    let failure;
    const zip = new Zip((error, chunk, final) => {
      if (error) failure = error;
      else if (chunk.length) output.push({ chunk, final });
    });
    const drain = async () => {
      if (failure) throw failure;
      for (const { chunk, final } of output) {
        for (let offset = 0; offset < chunk.length; offset += DEFAULT_CHUNK_SIZE) {
          const part = chunk.subarray(offset, offset + DEFAULT_CHUNK_SIZE);
          await this.sendFrame(part, this.totalBytesSent, Boolean(final && offset + part.length === chunk.length));
        }
      }
      output.length = 0;
    };
    try {
      for (const { file, sanitizedName } of deduplicateFilenames(files)) {
        if (this.isCancelled) return;
        const entry = new ZipPassThrough(sanitizedName);
        zip.add(entry);
        await drain();
        let offset = 0;
        do {
          if (this.isCancelled) return;
          const end = Math.min(offset + DEFAULT_CHUNK_SIZE, file.size);
          const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
          if (this.isCancelled) return;
          if (bytes.length !== end - offset) throw new Error('Incomplete ZIP entry read');
          entry.push(bytes, end === file.size);
          await drain();
          offset = end;
        } while (offset < file.size);
      }
      if (!this.isCancelled) {
        zip.end();
        await drain();
      }
    } finally {
      zip.terminate();
    }
  }
}
