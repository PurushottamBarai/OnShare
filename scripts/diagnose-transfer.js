import { chromium } from '@playwright/test';
import { appendFileSync } from 'node:fs';
import { installTransferProbe } from './transfer-probe.js';

const browser = await chromium.launch({ headless: false });
try {
  const page = await browser.newPage();
  await page.addInitScript(installTransferProbe);
  page.on('console', message => {
    if (!message.text().startsWith('OnShare metrics ')) return;
    console.info(message.text());
    appendFileSync('onshare-speed.log', new Date().toISOString() + ' ' + message.text() + '\n');
  });
  await page.goto('https://onshare.me/send', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type=file]').setInputFiles({
    name: 'OnShare-speed-test.bin', mimeType: 'application/octet-stream',
    buffer: Buffer.alloc(32 * 1024 * 1024),
  });
  console.info('Enter the other device’s receive code and send the generated 32 MiB file. Metrics are saved in onshare-speed.log. Close the browser when finished.');
  await page.waitForEvent('close', { timeout: 0 });
} finally {
  await browser.close();
}
