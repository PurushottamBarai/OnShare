import { decodeFrame } from './frame.js';
import { sanitizeFilename } from './senderPipeline.js';
import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('ReceiverSink');
const { transfer } = APP_CONFIG;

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
    this.totalBytesExpected = manifest.totalSize || 0;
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
    }).catch((err) => {
      log.error('Failed to write received file chunk', err);
      if (!this.isCancelled && this.onError) this.onError(err);
    });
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

  async initFileSystemTarget() {
    if (typeof window !== 'undefined' && 'showSaveFilePicker' in window) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: this.suggestedFilename,
        });
        this.fileHandle = handle;
        this.writableStream = await handle.createWritable();
        return true;
      } catch (err) {
        if (err?.name === 'AbortError') {
          log.debug('File save picker was cancelled by the user', err);
        } else {
          log.warn('File System Access API unavailable; falling back to blob download', err);
        }
        this.fileHandle = null;
        this.writableStream = null;
      }
    }
    return false;
  }

  bindDataChannel() {
    if (!this.dataChannel) return;

    this.dataChannel.binaryType = 'arraybuffer';
    this.dataChannel.onmessage = async (event) => {
      try {
        await this.handleFrameData(event.data);
      } catch (err) {
        log.error('Failed to process received frame', err);
        if (this.onError) this.onError(err);
      }
    };
  }

  async handleFrameData(rawData) {
    if (this.isCancelled || this.isCompleted) return;

    if (!this.startTime) this.startTime = Date.now();

    const { isFinal, payload } = decodeFrame(rawData);

    if (payload && payload.byteLength > 0) {
      this.totalBytesReceived += payload.byteLength;

      if (this.writableStream) {
        this.pendingWriteBatch.push(payload);
        this.pendingWriteBytes += payload.byteLength;

        if (this.pendingWriteBytes >= this.MAX_WRITE_BATCH_BYTES || isFinal) {
          this.flushWriteBatch();
        }
      } else {
        this.chunks.push(payload);
      }
    }

    this.reportProgress(isFinal);

    if (this.totalBytesReceived - this.lastAckBytes >= transfer.ackBatchBytes) {
      this.lastAckBytes = this.totalBytesReceived;
      if (this.controlChannel && this.controlChannel.readyState === 'open') {
        try {
          this.controlChannel.send(JSON.stringify({
            type: 'progress',
            bytesReceived: this.totalBytesReceived,
          }));
        } catch (err) {
          log.warn('Failed to send progress acknowledgement', err);
        }
      }
    }

    if (isFinal) {
      await this.finishDownload();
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
    const percent = Math.min(100, Math.round((this.totalBytesReceived / target) * 100));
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
    this.isCompleted = true;
    this.reportProgress(true);

    this.flushWriteBatch();

    if (this.writeQueue) {
      try {
        await this.writeQueue;
      } catch (err) {
        log.error('Pending file writes failed before download completed', err);
      }
    }

    let resultBlob = null;

    if (this.writableStream) {
      try {
        await this.writableStream.close();
      } catch (err) {
        log.error('Failed to finalize received file', err);
      }
      this.writableStream = null;
    } else {
      const mimeType = this.isZip
        ? 'application/zip'
        : (this.manifest.files?.[0]?.type || 'application/octet-stream');

      resultBlob = new Blob(this.chunks, { type: mimeType });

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
          bytes: this.totalBytesReceived,
        }));
      } catch (err) {
        log.warn('Failed to send completion acknowledgement', err);
      }
    }

    if (this.onComplete) {
      this.onComplete({
        filename: this.suggestedFilename,
        totalBytes: this.totalBytesReceived,
        blob: resultBlob,
      });
    }
  }

  cancel() {
    this.isCancelled = true;
    this.pendingWriteBatch = [];
    this.pendingWriteBytes = 0;
    this.writeQueue = Promise.resolve();
    if (this.writableStream) {
      try { this.writableStream.abort(); } catch (err) { log.debug('Failed to abort writable stream', err); }
      this.writableStream = null;
    }
    this.chunks = [];
    if (this.controlChannel && this.controlChannel.readyState === 'open') {
      try {
        this.controlChannel.send(JSON.stringify({ type: 'cancel' }));
      } catch (err) {
        log.warn('Failed to notify sender of cancellation', err);
      }
    }
  }
}
