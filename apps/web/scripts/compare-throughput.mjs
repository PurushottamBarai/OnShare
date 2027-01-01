// Local experiment only. No signaling server, TURN credentials or real files.
import { chromium } from '@playwright/test';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/transfer/receiverSink.js', import.meta.url));
const compareChunks = process.argv.includes('--chunks');
const [bundle] = await build({
  configFile: false, logLevel: 'error',
  plugins: [{
    name: 'benchmark-entry',
    transform(code, id) {
      if (compareChunks && id.endsWith('/transfer/frame.js')) {
        const setting = 'APP_CONFIG.transfer.chunkSize';
        if (!code.includes(setting)) throw Error('Cannot override the frame size for this benchmark');
        return code.replace(setting, 'window.benchmarkChunkSize');
      }
      if (id.endsWith('/transfer/receiverSink.js')) {
        return code + '\nexport { SenderPipeline } from "./senderPipeline.js";';
      }
    },
  }],
  build: { write: false, lib: { entry, name: 'Pipeline', formats: ['iife'] } },
});

async function run({ connections, streams, sizeMiB }) {
  const peers = [];
  const input = new Uint8Array(sizeMiB * 1048576);
  for (let i = 0; i < input.length; i += 65536) crypto.getRandomValues(input.subarray(i, i + 65536));
  const output = new Uint8Array(input.length);
  const sleep = () => new Promise(resolve => setTimeout(resolve, 10));
  async function connect() {
    const sender = new RTCPeerConnection();
    const receiver = new RTCPeerConnection();
    peers.push(sender, receiver);
    const remote = new Map();
    receiver.ondatachannel = ({ channel }) => remote.set(channel.label, channel);
    const channels = Array.from({ length: streams }, (_, i) => ({
      dataChannel: sender.createDataChannel('data' + i),
      controlChannel: sender.createDataChannel('control' + i),
    }));
    for (const [a, b] of [[sender, receiver], [receiver, sender]]) {
      await a.setLocalDescription();
      while (a.iceGatheringState !== 'complete') await sleep();
      await b.setRemoteDescription(a.localDescription);
    }
    while (remote.size !== streams * 2 || channels.some(c =>
      c.dataChannel.readyState !== 'open' || c.controlChannel.readyState !== 'open')) await sleep();
    return channels.map(({ dataChannel, controlChannel }) => ({
      dataChannel, controlChannel, rxData: remote.get(dataChannel.label), rxControl: remote.get(controlChannel.label),
    }));
  }
  try {
    const start = performance.now();
    const lanes = (await Promise.all(Array.from({ length: connections }, connect))).flat();
    const length = input.length / lanes.length;
    const jobs = lanes.map(({ dataChannel, controlChannel, rxData, rxControl }, i) => {
      let offset = i * length;
      const files = [new File([input.subarray(offset, offset + length)], 'part')];
      const transferId = String(i);
      const sink = new window.Pipeline.ReceiverSink({
        manifest: { files, transferId }, dataChannel: rxData, controlChannel: rxControl,
      });
      sink.writableStream = {
        write(bytes) { output.set(bytes, offset); offset += bytes.byteLength; },
        close() { if (offset !== (i + 1) * length) throw Error('Incomplete part'); },
      };
      return new window.Pipeline.SenderPipeline({ files, transferId, dataChannel, controlChannel });
    });
    const ready = performance.now();
    await Promise.all(jobs.map(job => job.start()));
    const end = performance.now();
    if (jobs.some(job => !job.confirmed) || !input.every((byte, i) => byte === output[i])) {
      throw Error('Transfer verification failed');
    }
    return { setupMs: Math.round(ready - start), transferMs: Math.round(end - ready),
      MiBs: +(sizeMiB * 1000 / (end - ready)).toFixed(3), verified: true };
  } finally {
    peers.forEach(p => p.close());
  }
}

const browser = await chromium.launch();
try {
  const cases = compareChunks
    ? [64, 16, 4, 16, 64].map(chunk => [40, 1, 1, chunk])
    : [[40, 1, 1], [40, 2, 1], [40, 1, 2], [40, 2, 1], [40, 1, 1], [0, 1, 1], [0, 2, 1]];
  for (const [delay, connections, streams, chunkKiB] of cases) {
    const page = await browser.newPage();
    const timeout = setTimeout(() => page.close(), 90000);
    try {
      if (compareChunks) await page.evaluate(kib => { window.benchmarkChunkSize = kib * 1024; }, chunkKiB);
      await page.addScriptTag({ content: bundle.output[0].code });
      const session = await page.context().newCDPSession(page);
      if (delay) await session.send('Network.emulateNetworkConditionsByRule', {
        offline: false, matchedNetworkConditions: [
          { urlPattern: '', latency: delay, downloadThroughput: -1, uploadThroughput: -1 },
        ],
      });
      const result = await page.evaluate(run, { connections, streams, sizeMiB: 4 });
      console.info(JSON.stringify({ delay, connections, streams, chunkKiB, ...result }));
    } finally {
      clearTimeout(timeout);
      await page.close();
    }
  }
} finally {
  await browser.close();
}
