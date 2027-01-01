import { createLogger } from '../utils/logger.js';
import { APP_CONFIG } from '../config.js';

const log = createLogger('PeerManager');
const { webrtc } = APP_CONFIG;

const CONNECTION_PHASE = {
  NEW: 'new',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  UNSTABLE: 'unstable',
  RECOVERING: 'recovering',
  FAILED: 'failed',
  CLOSED: 'closed',
};

/*
 * Connection phase machine
 *
 *   new ──► connecting ──► connected ──► unstable ──► recovering ──► connected
 *             │                │              │            │
 *             └────────────────┴──────────────┴────────────┴──► failed
 *
 * `failed` is terminal once the recovery budget is exhausted. `closed` is
 * terminal when close() is called. UI states remain CONNECTING / WAITING_ACCEPT
 * / ACCEPTED / DONE / FAILED; recovery happens without resetting the transfer.
 */
export class PeerManager {
  constructor({
    peerId,
    role,
    iceServers,
    signalingClient,
    onManifest,
    onControlMessage,
    onStateChange,
    onChannelsReady,
  }) {
    this.peerId = peerId;
    this.role = role;
    this.signalingClient = signalingClient;
    this.iceServers = (iceServers && iceServers.length > 0) ? iceServers : webrtc.defaultIceServers;
    this.onManifest = onManifest;
    this.onControlMessage = onControlMessage;
    this.onStateChange = onStateChange;
    this.onChannelsReady = onChannelsReady;

    this.pc = null;
    this.controlChannel = null;
    this.dataChannel = null;
    this.textChannel = null;
    this.state = 'CONNECTING';
    this.connectionPhase = CONNECTION_PHASE.NEW;
    this.pendingCandidates = [];
    this.negotiationTimer = null;
    this.recoveryDeadline = null;
    this.pendingManifest = null;
    this.recoveryTimer = null;
    this.recoveryAttempts = 0;
    this.manifestToSend = null;
    this.manifestRetryTimer = null;
    this.manifestRetryAttempts = 0;
    this.manifestRequestTimer = null;
    this.manifestRequestAttempts = 0;
    this.hasReceivedManifest = false;

    if (import.meta.env.DEV) globalThis.__activePeerManagers?.add(this);
  }

  isTerminated() {
    return Boolean(this.isClosing || this.state === 'FAILED' || this.state === 'CLOSED');
  }

  setState(newState, details = null) {
    if (this.isClosing || (this.state === 'DONE' && newState !== 'DONE')) return;
    if (this.state === 'FAILED' && newState !== 'FAILED') return;
    this.state = newState;
    if (this.onStateChange) {
      this.onStateChange(newState, details);
    }
  }

  setConnectionPhase(phase, details = null) {
    if (this.connectionPhase === phase) return;
    const previous = this.connectionPhase;
    this.connectionPhase = phase;
    log.debug('Connection phase changed', {
      from: previous,
      to: phase,
      recoveryAttempts: this.recoveryAttempts,
      ...(details || {}),
    });
  }

  startNegotiationTimer() {
    if (this.negotiationTimer || this.isClosing) return;
    this.negotiationTimer = setTimeout(() => {
      this.failConnection('Connection negotiation timed out. Please try again.');
    }, webrtc.negotiationTimeoutMs);
  }

  clearNegotiationTimer() {
    clearTimeout(this.negotiationTimer);
    this.negotiationTimer = null;
  }

  clearRecoveryTimer() {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  markConnected() {
    clearTimeout(this.recoveryDeadline);
    this.recoveryDeadline = null;
    this.clearRecoveryTimer();
    this.recoveryAttempts = 0;
    this.setConnectionPhase(CONNECTION_PHASE.CONNECTED);
  }

  failConnection(reason) {
    if (this.isClosing || this.state === 'FAILED' || this.state === 'DONE') return;
    this.clearNegotiationTimer();
    clearTimeout(this.recoveryDeadline);
    this.recoveryDeadline = null;
    this.clearManifestRetryTimer();
    this.clearManifestRequestTimer();
    this.clearRecoveryTimer();
    this.setConnectionPhase(CONNECTION_PHASE.FAILED, { reason });
    this.setState('FAILED', reason);
    if (this.isClosing || this.state !== 'FAILED') return;
    this.releaseResources();
    this.onStateChange = null;
    this.onControlMessage = null;
    this.onChannelsReady = null;
    this.onManifest = null;
  }

  releaseResources(flushNotice = false) {
    this.clearNegotiationTimer();
    clearTimeout(this.recoveryDeadline);
    this.recoveryDeadline = null;
    this.clearManifestRetryTimer();
    this.clearManifestRequestTimer();
    this.clearRecoveryTimer();
    this.pendingCandidates.length = 0;
    this.pendingManifest = null;
    const control = this.controlChannel;
    const channels = [control, this.dataChannel, this.textChannel].filter(Boolean);
    for (const channel of channels) {
      channel.onopen = channel.onmessage = channel.onclose = channel.onerror = null;
    }
    this.controlChannel = this.dataChannel = this.textChannel = null;
    const pc = this.pc;
    this.pc = null;
    if (pc) pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = null;
    let timer;
    const finish = () => {
      clearTimeout(timer);
      if (control) control.onclose = null;
      for (const channel of channels) {
        try { channel.close(); } catch (err) { log.debug('Failed to close channel', err); }
      }
      try { pc?.close(); } catch (err) { log.debug('Failed to close peer connection', err); }
    };
    // Closing the entire connection immediately can discard the final ordered
    // message. Detach callbacks now and allow the other end to close first.
    if (flushNotice && control && ['connecting', 'open'].includes(control.readyState)) {
      control.onclose = finish;
      timer = setTimeout(finish, webrtc.closeFlushMs);
    } else finish();
    if (import.meta.env.DEV) globalThis.__activePeerManagers?.delete(this);
  }

  scheduleRecovery(reason, delayOverride = null) {
    if (this.isTerminated() || !this.pc) return;
    if (this.pc.connectionState === 'connected') {
      this.markConnected();
      return;
    }
    // An ICE restart can itself hang inside an awaited browser operation.
    if (!this.recoveryDeadline) {
      this.recoveryDeadline = setTimeout(() => {
        if (this.pc?.connectionState === 'connected') this.markConnected();
        else this.failConnection('Connection could not be recovered');
      }, webrtc.negotiationTimeoutMs);
    }
    if (this.recoveryTimer) {
      if (reason !== 'failed') return;
      this.clearRecoveryTimer();
    }
    if (this.recoveryAttempts >= webrtc.maxRecoveryAttempts) {
      const finalDelay = delayOverride === null ? webrtc.recoveryMaxDelayMs : delayOverride;
      this.recoveryTimer = setTimeout(() => {
        this.recoveryTimer = null;
        if (this.isClosing || !this.pc) return;
        if (this.pc.connectionState === 'connected') {
          this.markConnected();
          return;
        }
        this.failConnection('Connection could not be recovered');
      }, finalDelay);
      return;
    }
    const delay = delayOverride === null
      ? Math.min(webrtc.recoveryBaseDelayMs * (2 ** this.recoveryAttempts), webrtc.recoveryMaxDelayMs)
      : delayOverride;
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      this.attemptRecovery(reason);
    }, delay);
  }

  async attemptRecovery(reason) {
    if (this.isTerminated() || !this.pc) return;
    if (this.pc.connectionState === 'connected') {
      this.markConnected();
      return;
    }
    if (this.recoveryAttempts >= webrtc.maxRecoveryAttempts) {
      this.failConnection('Connection could not be recovered');
      return;
    }

    this.recoveryAttempts += 1;
    this.setConnectionPhase(CONNECTION_PHASE.RECOVERING, {
      reason,
      attempt: this.recoveryAttempts,
    });

    if (this.role === 'sender') {
      await this.restartIceAndRenegotiate();
    } else {
      log.warn('Waiting for remote ICE restart', undefined, {
        peerId: this.peerId,
        attempt: this.recoveryAttempts,
      });
      this.scheduleRecovery('awaiting_remote_restart');
    }
  }

  async restartIceAndRenegotiate() {
    if (this.isTerminated() || !this.pc) return;
    if (!this.pc.remoteDescription || this.pc.signalingState !== 'stable') {
      log.warn('Delaying ICE restart until signaling is stable', undefined, {
        peerId: this.peerId,
        signalingState: this.pc.signalingState,
      });
      this.scheduleRecovery('signaling_busy');
      return;
    }

    try {
      if (typeof this.pc.restartIce === 'function') {
        this.pc.restartIce();
      }
      const offer = await this.pc.createOffer({ iceRestart: true });
      if (this.isTerminated() || !this.pc) return;
      if (this.pc.signalingState !== 'stable') {
        this.scheduleRecovery('signaling_busy');
        return;
      }
      await this.pc.setLocalDescription(offer);
      if (this.isTerminated() || !this.pc) return;
      this.signalingClient.sendSignal('signal.offer', this.peerId, offer);
      log.debug('Sent ICE restart offer', {
        peerId: this.peerId,
        attempt: this.recoveryAttempts,
      });
      this.scheduleRecovery('renegotiation_pending');
    } catch (err) {
      if (this.isTerminated()) return;
      log.error('ICE restart negotiation failed', err, {
        peerId: this.peerId,
        attempt: this.recoveryAttempts,
      });
      this.scheduleRecovery('renegotiation_failed');
    }
  }

  handleConnectionStateChange() {
    if (this.isTerminated() || !this.pc) return;
    const pcState = this.pc.connectionState;

    if (pcState === 'connected') {
      this.markConnected();
      return;
    }
    if (pcState === 'disconnected') {
      this.setConnectionPhase(CONNECTION_PHASE.UNSTABLE, { reason: 'disconnected' });
      this.scheduleRecovery('disconnected', webrtc.disconnectGraceMs);
      return;
    }
    if (pcState === 'failed') {
      this.setConnectionPhase(CONNECTION_PHASE.UNSTABLE, { reason: 'failed' });
      this.scheduleRecovery('failed', 0);
      return;
    }
    if (pcState === 'closed') {
      this.failConnection('Peer connection closed');
      return;
    }
    if (pcState === 'connecting') {
      this.setConnectionPhase(CONNECTION_PHASE.CONNECTING);
    }
  }

  async init(manifestToSend = null) {
    if (this.isTerminated()) return;
    this.startNegotiationTimer();
    try {
      await this.initializePeer(manifestToSend);
    } catch (err) {
      if (this.isTerminated()) return;
      log.error('Could not initialize peer connection', err);
      this.failConnection('Connection negotiation failed. Please try again.');
    }
  }

  async initializePeer(manifestToSend) {
    if (typeof RTCPeerConnection === 'undefined') {
      this.failConnection('WebRTC not supported in this environment');
      return;
    }

    this.manifestToSend = manifestToSend;

    this.pc = new RTCPeerConnection({
      iceServers: this.iceServers,
    });

    this.setConnectionPhase(CONNECTION_PHASE.CONNECTING);

    this.pc.onicecandidate = (event) => {
      if (!this.isClosing && event.candidate) {
        this.signalingClient.sendSignal('signal.ice', this.peerId, event.candidate);
      }
    };

    this.pc.onconnectionstatechange = () => {
      this.handleConnectionStateChange();
    };

    if (this.role === 'sender') {
      this.controlChannel = this.pc.createDataChannel('control', { ordered: true });
      this.dataChannel = this.pc.createDataChannel('data', { ordered: true });
      this.dataChannel.binaryType = 'arraybuffer';
      this.textChannel = this.pc.createDataChannel('text', { ordered: true });
      this.textChannel.binaryType = 'arraybuffer';
      if (manifestToSend?.mode === 'text') {
        this.textChannel.onclose = () => this.failConnection('Live Text channel closed.');
      }

      this.setupControlChannel(this.controlChannel, manifestToSend);

      if (this.onChannelsReady) {
        this.onChannelsReady({
          controlChannel: this.controlChannel,
          dataChannel: this.dataChannel,
          textChannel: this.textChannel,
        });
      }

      const offer = await this.pc.createOffer();
      if (this.isTerminated() || !this.pc) return;
      await this.pc.setLocalDescription(offer);
      if (this.isTerminated() || !this.pc) return;
      if (this.signalingClient.sendSignal('signal.offer', this.peerId, offer) === false) {
        this.failConnection('Could not send connection offer. Please try again.');
      }
    } else {
      this.pc.ondatachannel = (event) => {
        if (this.isTerminated()) {
          event.channel.close();
          return;
        }
        const { label } = event.channel;
        if (label === 'control') {
          this.controlChannel = event.channel;
          this.setupControlChannel(this.controlChannel, null);
        } else if (label === 'data') {
          this.dataChannel = event.channel;
          this.dataChannel.binaryType = 'arraybuffer';
        } else if (label === 'text') {
          this.textChannel = event.channel;
          this.textChannel.binaryType = 'arraybuffer';
          this.textChannel.onclose = () => {
            if (this.receivedMode === 'text') this.failConnection('Live Text channel closed.');
          };
        }

        if (label === 'data' || label === 'text') {
          event.channel.onopen = () => this.presentManifest();
          this.presentManifest();
        }

        if (this.controlChannel && (this.dataChannel || this.textChannel)) {
          if (this.onChannelsReady) {
            this.onChannelsReady({
              controlChannel: this.controlChannel,
              dataChannel: this.dataChannel,
              textChannel: this.textChannel,
            });
          }
        }
      };
    }
  }

  acknowledgeManifest() {
    try {
      this.controlChannel.send(JSON.stringify({ type: 'manifest_ack', transferId: this.receivedTransferId }));
    } catch (err) {
      log.warn('Failed to acknowledge manifest', err);
    }
  }

  presentManifest() {
    const manifest = this.pendingManifest;
    if (this.isTerminated() || !manifest || this.controlChannel?.readyState !== 'open') return;
    const channel = manifest.mode === 'text' ? this.textChannel : this.dataChannel;
    if (channel?.readyState !== 'open') return;

    // Keep the deadline until the receiver can actually use the offered channel.
    this.pendingManifest = null;
    this.receivedMode = manifest.mode;
    this.acknowledgeManifest();
    this.clearNegotiationTimer();
    this.setState('WAITING_ACCEPT', manifest);
    this.onManifest?.(manifest);
  }

  clearManifestRetryTimer() {
    if (this.manifestRetryTimer) {
      clearTimeout(this.manifestRetryTimer);
      this.manifestRetryTimer = null;
    }
  }

  clearManifestRequestTimer() {
    if (this.manifestRequestTimer) {
      clearTimeout(this.manifestRequestTimer);
      this.manifestRequestTimer = null;
    }
  }

  sendManifestIfReady(channel = this.controlChannel) {
    if (this.role !== 'sender' || !this.manifestToSend || !channel || channel.readyState !== 'open') {
      return false;
    }
    try {
      channel.send(JSON.stringify({
        type: 'manifest',
        ...this.manifestToSend,
      }));
      this.setState('WAITING_ACCEPT');
      return true;
    } catch (err) {
      log.error('Failed to send manifest on control channel', err);
      return false;
    }
  }

  requestManifestIfReady(channel = this.controlChannel) {
    if (this.role !== 'receiver' || this.hasReceivedManifest || !channel || channel.readyState !== 'open') {
      return false;
    }
    try {
      channel.send(JSON.stringify({ type: 'request_manifest' }));
      return true;
    } catch (err) {
      log.warn('Failed to request manifest on control channel', err);
      return false;
    }
  }

  scheduleManifestResend(channel = this.controlChannel) {
    if (this.manifestRetryTimer || !channel) return;
    if (this.manifestRetryAttempts >= webrtc.maxManifestAttempts) {
      log.warn('Manifest retry budget exhausted', undefined, {
        peerId: this.peerId,
        attempts: this.manifestRetryAttempts,
      });
      return;
    }

    const attempt = this.manifestRetryAttempts;
    this.manifestRetryAttempts += 1;
    const delay = Math.min(webrtc.manifestRetryBaseMs * (2 ** attempt), webrtc.manifestRetryMaxMs);
    this.manifestRetryTimer = setTimeout(() => {
      this.manifestRetryTimer = null;
      if (
        this.isTerminated()
        || this.state !== 'WAITING_ACCEPT'
        || this.role !== 'sender'
        || channel.readyState !== 'open'
      ) {
        return;
      }
      this.sendManifestIfReady(channel);
      this.scheduleManifestResend(channel);
    }, delay);
  }

  scheduleManifestRequest(channel = this.controlChannel) {
    if (this.manifestRequestTimer || !channel || this.hasReceivedManifest) return;
    if (this.manifestRequestAttempts >= webrtc.maxManifestAttempts) {
      log.warn('Manifest request retry budget exhausted', undefined, {
        peerId: this.peerId,
        attempts: this.manifestRequestAttempts,
      });
      return;
    }

    const attempt = this.manifestRequestAttempts;
    this.manifestRequestAttempts += 1;
    const delay = Math.min(webrtc.manifestRetryBaseMs * (2 ** attempt), webrtc.manifestRetryMaxMs);
    this.manifestRequestTimer = setTimeout(() => {
      this.manifestRequestTimer = null;
      if (this.isTerminated() || this.hasReceivedManifest || channel.readyState !== 'open') {
        return;
      }
      this.requestManifestIfReady(channel);
      this.scheduleManifestRequest(channel);
    }, delay);
  }

  startControlFlow(channel) {
    this.clearManifestRetryTimer();
    this.clearManifestRequestTimer();

    if (this.role === 'sender') {
      this.manifestRetryAttempts = 0;
      if (this.sendManifestIfReady(channel)) {
        this.scheduleManifestResend(channel);
      }
    } else if (this.role === 'receiver') {
      this.manifestRequestAttempts = 0;
      if (this.requestManifestIfReady(channel)) {
        this.scheduleManifestRequest(channel);
      }
    }
  }

  sendManifest(manifest) {
    this.startNegotiationTimer();
    this.manifestToSend = manifest;
    this.clearManifestRetryTimer();
    this.manifestRetryAttempts = 0;
    if (this.sendManifestIfReady()) {
      this.scheduleManifestResend(this.controlChannel);
    }
  }

  setupControlChannel(channel, manifestToSend) {
    if (manifestToSend) {
      this.manifestToSend = manifestToSend;
    }

    channel.onopen = () => {
      if (this.isTerminated()) return;
      this.startControlFlow(channel);
    };

    if (channel.readyState === 'open') {
      this.startControlFlow(channel);
    }

    channel.onmessage = (event) => {
      if (this.isTerminated()) return;
      try {
        const data = JSON.parse(event.data);

        if (this.onControlMessage) {
          this.onControlMessage(data);
        }

        if (data.type === 'request_manifest') {
          if (this.role === 'sender' && this.state !== 'ACCEPTED' && this.state !== 'DONE') {
            this.clearManifestRetryTimer();
            this.manifestRetryAttempts = 0;
            if (this.sendManifestIfReady(channel)) {
              this.scheduleManifestResend(channel);
            }
          }
        } else if (data.type === 'manifest_ack') {
          if (this.role !== 'sender' || !this.manifestToSend || data.transferId !== this.manifestToSend.transferId) return;
          this.clearNegotiationTimer();
          this.clearManifestRetryTimer();
          this.manifestRetryAttempts = 0;
        } else if (data.type === 'manifest') {
          if (this.role !== 'receiver') return;
          const duplicate = this.hasReceivedManifest && this.receivedTransferId === data.transferId;
          this.receivedTransferId = data.transferId;
          this.hasReceivedManifest = true;
          this.clearManifestRequestTimer();
          this.manifestRequestAttempts = 0;
          if (duplicate) {
            if (!this.pendingManifest) this.acknowledgeManifest();
            return;
          }
          this.pendingManifest = data;
          this.presentManifest();
        } else if (data.type === 'accept') {
          if (this.role !== 'sender' || this.state !== 'WAITING_ACCEPT' ||
              data.transferId !== this.manifestToSend?.transferId) return;
          this.allowDeflate = data.frameCompression === 'deflate-v1';
          this.clearNegotiationTimer();
          this.clearManifestRetryTimer();
          this.clearManifestRequestTimer();
          this.manifestRetryAttempts = 0;
          this.setState('ACCEPTED');
        } else if (data.type === 'decline') {
          if (this.role !== 'sender' || (data.transferId && data.transferId !== this.manifestToSend?.transferId)) return;
          this.clearManifestRetryTimer();
          this.clearManifestRequestTimer();
          this.setState('DECLINED');
        } else if (data.type === 'cancel') {
          const current = this.role === 'sender' ? this.manifestToSend?.transferId : this.receivedTransferId;
          if (data.transferId && data.transferId !== current) return;
          this.clearManifestRetryTimer();
          this.clearManifestRequestTimer();
          if (data.reason === 'failed') {
            this.failConnection(this.role === 'sender' ? 'The receiver could not save the transfer.' : 'The sender could not send the files.');
          } else {
            this.setState('CANCELLED');
          }
        }
      } catch (err) {
        log.error('Error parsing control channel message', err);
      }
    };

    channel.onclose = () => {
      this.clearManifestRetryTimer();
      this.clearManifestRequestTimer();
      if (!this.isTerminated() && !['DECLINED', 'DONE'].includes(this.state)) {
        this.setState('CLOSED');
      }
    };

    channel.onerror = (err) => {
      this.clearManifestRetryTimer();
      this.clearManifestRequestTimer();
      log.error('Control channel error', err);
      this.failConnection('Control channel failed. Please try again.');
    };
  }

  async handleSignal(signal) {
    if (!this.pc || this.isTerminated()) return;

    try {
      const data = signal.payload?.payload !== undefined ? signal.payload.payload : signal.payload;
      if (!data) return;

      const isRecovering = this.recoveryAttempts > 0
        || this.connectionPhase === CONNECTION_PHASE.RECOVERING
        || this.connectionPhase === CONNECTION_PHASE.UNSTABLE;

      if (signal.type === 'signal.offer') {
        if (isRecovering) {
          this.clearRecoveryTimer();
          this.recoveryAttempts = 0;
          this.setConnectionPhase(CONNECTION_PHASE.RECOVERING, { reason: 'remote_offer' });
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(data));
        if (this.isTerminated() || !this.pc) return;
        while (this.pendingCandidates.length > 0) {
          const cand = this.pendingCandidates.shift();
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch (err) {
            log.warn('Failed to add buffered ICE candidate', err);
          }
          if (this.isTerminated() || !this.pc) return;
        }
        if (this.isTerminated() || !this.pc) return;
        const answer = await this.pc.createAnswer();
        if (this.isTerminated() || !this.pc) return;
        await this.pc.setLocalDescription(answer);
        if (this.isTerminated() || !this.pc) return;
        if (this.signalingClient.sendSignal('signal.answer', 'sender', answer) === false && !isRecovering) {
          this.failConnection('Could not send connection answer. Please try again.');
          return;
        }
        if (isRecovering) {
          this.scheduleRecovery('answer_sent');
        }
      } else if (signal.type === 'signal.answer') {
        if (isRecovering) {
          this.clearRecoveryTimer();
          this.setConnectionPhase(CONNECTION_PHASE.RECOVERING, { reason: 'remote_answer' });
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(data));
        if (this.isTerminated() || !this.pc) return;
        while (this.pendingCandidates.length > 0) {
          const cand = this.pendingCandidates.shift();
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch (err) {
            log.warn('Failed to add buffered ICE candidate', err);
          }
          if (this.isTerminated() || !this.pc) return;
        }
        if (isRecovering) {
          this.scheduleRecovery('answer_applied');
        }
      } else if (signal.type === 'signal.ice') {
        if (!this.pc.remoteDescription) {
          this.pendingCandidates.push(data);
        } else {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(data));
          } catch (err) {
            log.warn('Failed to add ICE candidate', err);
          }
        }
      }
    } catch (err) {
      if (this.isTerminated()) return;
      log.error('handleSignal failed', err, { signalType: signal.type });
      if (signal.type === 'signal.offer' || signal.type === 'signal.answer') {
        if (this.negotiationTimer) this.failConnection('Connection negotiation failed. Please try again.');
        else this.scheduleRecovery('negotiation_failed');
      }
    }
  }

  acceptTransfer() {
    const channel = this.receivedMode === 'text' ? this.textChannel : this.dataChannel;
    if (this.controlChannel?.readyState === 'open' && channel?.readyState === 'open') {
      try {
        this.controlChannel.send(JSON.stringify({
          type: 'accept', transferId: this.receivedTransferId,
          frameCompression: this.receivedMode === 'files' ? 'deflate-v1' : undefined,
        }));
        this.setState('ACCEPTED');
        return true;
      } catch (err) {
        log.warn('Failed to send acceptance', err);
      }
    }
    this.failConnection('Connection closed before acceptance. Please try again.');
    return false;
  }

  notifyTransferEnd(type) {
    const transferId = this.role === 'sender' ? this.manifestToSend?.transferId : this.receivedTransferId;
    try {
      if (this.controlChannel?.readyState === 'open') {
        this.controlChannel.send(JSON.stringify({ type, transferId }));
      }
    } catch (err) {
      log.warn('Failed to notify peer of transfer end', err);
    }
  }

  declineTransfer() {
    this.notifyTransferEnd('decline');
    this.setState('DECLINED');
    this.close(true);
  }

  close(flushNotice = false) {
    if (this.isClosing) return;
    this.isClosing = true;
    this.setConnectionPhase(CONNECTION_PHASE.CLOSED);
    this.onStateChange = null;
    this.onControlMessage = null;
    this.onChannelsReady = null;
    this.onManifest = null;
    this.releaseResources(flushNotice);
    this.state = 'CLOSED';
  }
}
