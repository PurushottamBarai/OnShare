// Playwright injects this function into the diagnostic sender only.
export function installTransferProbe() {
  if (window !== window.top) return;
  const create = RTCPeerConnection.prototype.createDataChannel;
  const peers = new WeakMap();
  let sequence = 0;
  RTCPeerConnection.prototype.createDataChannel = function (...args) {
    const channel = create.apply(this, args);
    const pc = this;
    if (!peers.has(pc)) peers.set(pc, { number: ++sequence });
    const peer = peers.get(pc);
    if (channel.label === 'data') {
      peer.data = channel;
      peer.sent = 0;
      peer.wireBytes = 0;
      const send = channel.send.bind(channel);
      channel.send = frame => {
        send(frame);
        // The data channel carries a 12-byte frame header before each payload.
        peer.wireBytes += frame.byteLength;
        peer.sent += (frame[0] & 2) ? (frame[1] * 256 + frame[2] + 1) : frame.byteLength - 12;
      };
    }
    if (channel.label !== 'control') return channel;

    let started, timer, sampling = false;
    let acknowledged = 0;
    let route = {};
    const report = status => {
      const seconds = (performance.now() - started) / 1000;
      const mib = acknowledged / 1048576;
      const result = {
        peer: peer.number, status, ...route,
        seconds: +seconds.toFixed(2),
        receivedMiB: +mib.toFixed(2),
        frameBytes: peer.wireBytes,
        averageMiBs: seconds > 0 ? +(mib / seconds).toFixed(2) : 0,
        queuedKiB: Math.round((peer.data?.bufferedAmount ?? 0) / 1024),
        unconfirmedKiB: Math.round((peer.sent - acknowledged) / 1024),
      };
      console.info('OnShare metrics ' + JSON.stringify(result));
      if (status !== 'sending') {
        clearInterval(timer);
        started = undefined;
      }
    };
    const sample = async () => {
      if (sampling) return;
      sampling = true;
      try {
        const stats = await pc.getStats();
        const entries = [...stats.values()];
        const transport = entries.find(s => s.type === 'transport' && s.selectedCandidatePairId);
        const pair = stats.get(transport?.selectedCandidatePairId);
        const local = stats.get(pair?.localCandidateId);
        const remote = stats.get(pair?.remoteCandidateId);
        const types = [local?.candidateType, remote?.candidateType];
        route = {
          path: types.includes('relay') ? 'relay' : types.every(Boolean) ? 'direct' : 'unknown',
          protocol: local?.protocol,
          senderRelayProtocol: local?.relayProtocol,
          rttMs: pair?.currentRoundTripTime == null ? null : Math.round(pair.currentRoundTripTime * 1000),
        };
      } catch {
        route = { path: 'unknown' };
      } finally {
        sampling = false;
      }
      if (started != null) report('sending');
    };
    channel.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg?.type === 'accept' && started == null && peer.data) {
        started = performance.now();
        acknowledged = 0;
        timer = setInterval(sample, 2000);
        sample();
      }
      if (started == null) return;
      if (msg?.type === 'progress') acknowledged = msg.bytesReceived;
      if (msg?.type === 'complete') {
        acknowledged = msg.bytes;
        report('completed');
      }
      if (msg?.type === 'cancel') report('cancelled');
    });
    channel.addEventListener('close', () => {
      if (started != null) report('closed');
    });
    return channel;
  };
}
