import { decodeFrame } from './frame.js';
import { sanitizeFilename, wireSize } from './senderPipeline.js';
import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('ReceiverSink');
const { transfer } = APP_CONFIG;

function canSaveToDisk() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

export function requiresDiskSave(manifest) {
  if (manifest?.mode !== 'files' || canSaveToDisk()) return false;
  return (manifest.wireSize ?? manifest.totalSize) > transfer.maxMemoryDownloadBytes;
}

export class ReceiverSink {
  constructor({
    manifest,
    controlChannel,
    dataChannel,
    onProgress,
    onComplete,
    onError,
  }) {
    this.manifest = manifest || {};
    this.controlChannel = controlChannel;
    this.dataChannel = dataChannel;
    this.onProgress = onProgress;
    this.onComplete = onComplete;
    this.onError = onError;

    this.totalBytesReceived = 0;
    this.totalBytesExpected = wireSize(manifest.files || []);
    this.writtenBytes = 0;
    this.finalReceived = false;
    this.isZip = Boolean(manifest.zip || (manifest.files && manifest.files.length > 1));
    this.suggestedFilename = this.determineFilename();

    this.fileHandle = null;
    this.writableStream = null;
    this.writeQueue = Promise.resolve();
    this.pendingWriteBatch = [];
    this.pendingWriteBytes = 0;
    this.MAX_WRITE_BATCH_BYTES = transfer.maxWriteBatchBytes;
    this.chunks = [];
    this.isCompleted = false;
    this.isCancelled = false;
    this.startTime = null;
    this.lastAckBytes = 0;
    this.lastProgressReportTime = 0;
    this.PROGRESS_THROTTLE_MS = transfer.progressThrottleMs;

    this.bindDataChannel();
  }

  flushWriteBatch() {
    if (!this.writableStream || this.pendingWriteBatch.length === 0) return;

    let bufferToWrite;
    if (this.pendingWriteBatch.length === 1) {
      bufferToWrite = this.pendingWriteBatch[0];
    } else {
      const merged = new Uint8Array(this.pendingWriteBytes);
      let offset = 0;
      for (let i = 0; i < this.pendingWriteBatch.length; i++) {
        merged.set(this.pendingWriteBatch[i], offset);
        offset += this.pendingWriteBatch[i].byteLength;
      }
      bufferToWrite = merged;
    }

    this.pendingWriteBatch = [];
    this.pendingWriteBytes = 0;

    this.writeQueue = this.writeQueue.then(async () => {
      if (this.isCancelled || !this.writableStream) return;
      await this.writableStream.write(bufferToWrite);
      if (!this.isCancelled) this.acknowledge(bufferToWrite.byteLength);
    }).catch(err => this.fail(err));
  }

  determineFilename() {
    if (this.isZip) {
      return this.manifest.zipFilename || 'OnShare-Archive.zip';
    }
    if (this.manifest.files && this.manifest.files.length === 1) {
      return sanitizeFilename(this.manifest.files[0].name);
    }
    return 'OnShare-Download';
  }

  fail(error) {
    if (this.isCancelled || this.isCompleted) return;
    this.cancel(true, 'failed');
    this.onError?.(error);
  }

  acknowledge(length) {
    this.writtenBytes += length;
    if (this.writtenBytes - this.lastAckBytes >= transfer.ackBatchBytes && this.controlChannel?.readyState === 'open') {
      this.lastAckBytes = this.writtenBytes;
      this.controlChannel.send(JSON.stringify({
        type: 'progress', transferId: this.manifest.transferId, bytesReceived: this.writtenBytes,
      }));
    }
  }

  async initFileSystemTarget() {
    const files = this.manifest.files || [];
    if (!files.length || files.some(file => !Number.isSafeInteger(file.size) || file.size < 0) ||
        files.reduce((sum, file) => sum + file.size, 0) !== this.manifest.totalSize ||
        !Number.isSafeInteger(this.totalBytesExpected) ||
        (this.manifest.wireSize !== undefined && this.manifest.wireSize !== this.totalBytesExpected)) {
      throw new Error('Invalid file manifest');
    }
    if (canSaveToDisk()) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: this.suggestedFilename });
        if (this.isCancelled) return false;
        const stream = await handle.createWritable();
        if (this.isCancelled) {
          await stream.abort();
          return false;
        }
        this.fileHandle = handle;
        this.writableStream = stream;
        return true;
      } catch (err) {
        if (err.name === 'AbortError') {
          this.cancel();
          throw err;
        }
        if (err.name !== 'SecurityError' && err.name !== 'NotSupportedError') throw err;
      }
    }
    if (this.totalBytesExpected > transfer.maxMemoryDownloadBytes) {
      throw new Error('This file requires a browser that supports saving directly to disk.');
    }
    return false;
  }

  bindDataChannel() {
    if (!this.dataChannel) return;

    this.dataChannel.binaryType = 'arraybuffer';
    this.dataChannel.onmessage = event => this.handleFrameData(event.data);
  }

  async handleFrameData(rawData) {
    if (this.isCancelled || this.isCompleted) return;
    try {
      if (!this.startTime) this.startTime = Date.now();
      const { offset, flags, isFinal, payload } = decodeFrame(rawData);
      const next = offset + payload.byteLength;
      if (this.finalReceived || flags > 1 || offset !== this.totalBytesReceived ||
          (!payload.byteLength && !isFinal) || next > this.totalBytesExpected ||
          isFinal !== (next === this.totalBytesExpected)) {
        throw new Error('Invalid file offset or length');
      }
      this.finalReceived = isFinal;
      this.totalBytesReceived = next;
      if (this.writableStream) {
        if (next - this.writtenBytes > transfer.maxUnacknowledgedBytes) throw new Error('Write queue limit exceeded');
        if (payload.byteLength) {
          this.pendingWriteBatch.push(payload);
          this.pendingWriteBytes += payload.byteLength;
        }
        if (this.pendingWriteBytes >= this.MAX_WRITE_BATCH_BYTES || isFinal) this.flushWriteBatch();
      } else {
        if (next > transfer.maxMemoryDownloadBytes) throw new Error('Memory download limit exceeded');
        this.chunks.push(payload);
        this.acknowledge(payload.byteLength);
      }
      this.reportProgress(isFinal);
      if (isFinal) await this.finishDownload();
    } catch (err) {
      this.fail(err);
    }
  }

  reportProgress(force = false) {
    const now = performance.now();
    if (!force && this.lastProgressReportTime && (now - this.lastProgressReportTime < this.PROGRESS_THROTTLE_MS)) {
      return;
    }
    this.lastProgressReportTime = now;

    const elapsedSec = (Date.now() - (this.startTime || Date.now())) / 1000;
    const speedBps = elapsedSec > 0 ? this.totalBytesReceived / elapsedSec : 0;
    const target = this.totalBytesExpected || this.totalBytesReceived || 1;
    const percent = this.isCompleted ? 100 : Math.min(99, Math.round((this.totalBytesReceived / target) * 100));
    const remainingBytes = Math.max(0, target - this.totalBytesReceived);
    const timeRemainingSec = speedBps > 0 ? Math.ceil(remainingBytes / speedBps) : 0;

    if (this.onProgress) {
      this.onProgress({
        bytesReceived: this.totalBytesReceived,
        totalSize: target,
        percent,
        speedBps,
        timeRemainingSec,
      });
    }
  }

  async finishDownload() {
    await this.writeQueue;
    if (this.isCancelled) return;
    if (!this.finalReceived || this.writtenBytes !== this.totalBytesExpected) throw new Error('Incomplete download');
    let resultBlob = null;
    if (this.writableStream) {
      await this.writableStream.close();
      if (this.isCancelled) return;
      this.writableStream = null;
    } else {
      const mimeType = this.isZip
        ? 'application/zip'
        : (this.manifest.files?.[0]?.type || 'application/octet-stream');

      resultBlob = new Blob(this.chunks, { type: mimeType });
      this.chunks = [];

      if (typeof document !== 'undefined' && typeof window !== 'undefined') {
        const url = URL.createObjectURL(resultBlob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        a.download = this.suggestedFilename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        }, transfer.objectUrlRevokeDelayMs);
      }
    }

    if (this.controlChannel && this.controlChannel.readyState === 'open') {
      try {
        this.controlChannel.send(JSON.stringify({
          type: 'complete',
          delivery: resultBlob ? 'download' : 'saved',
          transferId: this.manifest.transferId,
          bytes: this.totalBytesReceived,
        }));
      } catch (err) {
        log.warn('Failed to send completion acknowledgement', err);
      }
    }

    this.isCompleted = true;
    this.reportProgress(true);
    if (this.onComplete) {
      this.onComplete({
        filename: this.suggestedFilename,
        totalBytes: this.totalBytesReceived,
        blob: resultBlob,
      });
    }
  }

  cancel(notify = true, reason = 'cancelled') {
    if (this.isCompleted || this.isCancelled) return;
    if (this.dataChannel) this.dataChannel.onmessage = null;
    this.isCancelled = true;
    this.pendingWriteBatch = [];
    this.pendingWriteBytes = 0;
    this.writeQueue = Promise.resolve();
    if (this.writableStream) {
      const stream = this.writableStream;
      Promise.resolve().then(() => stream.abort()).catch(err => log.debug('Failed to abort writable stream', err));
      this.writableStream = null;
    }
    this.chunks = [];
    if (notify && this.controlChannel && this.controlChannel.readyState === 'open') {
      try {
        this.controlChannel.send(JSON.stringify({ type: 'cancel', transferId: this.manifest.transferId, reason }));
      } catch (err) {
        log.warn('Failed to notify sender of cancellation', err);
      }
    }
  }
}
