import { test, expect } from '@playwright/test';
import { setupWorkerContext } from './test-setup.js';
import { installTransferProbe } from '../../scripts/transfer-probe.js';

test.describe('Part 4: WebRTC File Transfer & Live Text Sharing', () => {
  test.beforeEach(async ({ browser, context, request }, testInfo) => {
    await setupWorkerContext({ browser, context, request }, testInfo);
  });

  test.afterEach(async ({ browser, page }) => {
    const pages = [];
    if (page && !page.isClosed()) pages.push(page);
    if (browser) {
      for (const ctx of browser.contexts()) {
        for (const p of ctx.pages()) {
          if (!p.isClosed() && !pages.includes(p)) pages.push(p);
        }
      }
    }

    for (const p of pages) {
      try {
        await p.evaluate(() => {
          if (window.__activePeerManagers) {
            for (const pm of window.__activePeerManagers) {
              try { pm.close(); } catch { /* ignore */ }
            }
            window.__activePeerManagers.clear();
          }
          if (window.__activeTextSessions) {
            for (const ts of window.__activeTextSessions) {
              try { ts.destroy(); } catch { /* ignore */ }
            }
            window.__activeTextSessions.clear();
          }
        });
      } catch {
        // Page might be already closed
      }
    }

    if (browser) {
      for (const ctx of browser.contexts()) {
        try { await ctx.close(); } catch { /* ignore */ }
      }
    }
  });

  test('idle tabs stay unmounted and navigation preserves unsent files and text', async ({ page }) => {
    await page.goto('/send');
    const tab = path => page.locator(`[data-testid="route-dashboard"] a[href="/${path}"]`);
    await tab('text').waitFor();
    await expect(page.getByTestId('receive-code')).toHaveCount(0);
    await expect(page.locator('textarea')).toHaveCount(0);
    await page.setInputFiles('input[type="file"]', {
      name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('keep'),
    });
    await tab('text').click();
    await page.locator('textarea').fill('keep this draft');
    await tab('send').click();
    await expect(page.getByText('draft.txt')).toBeVisible();
    await tab('text').click();
    await expect(page.locator('textarea')).toHaveValue('keep this draft');
    await expect(page.getByTestId('receive-code')).toHaveCount(0);
  });

  test('stopping an offer and dismissing the save picker report the correct side across a retry', async ({ browser }) => {
    const sender = await (await browser.newContext()).newPage();
    const receiver = await (await browser.newContext()).newPage();
    await Promise.all([sender.goto('/send'), receiver.goto('/receive')]);
    await sender.setInputFiles('input[type="file"]', {
      name: 'offer.txt', mimeType: 'text/plain', buffer: Buffer.from('offer'),
    });
    const display = receiver.getByTestId('receive-code');
    const accept = receiver.getByTestId('receive-accept-btn');
    const match = async () => {
      await expect(display).toHaveText(/\d{3} \d{3}/);
      await sender.locator('input[maxlength="6"]:visible').fill((await display.innerText()).replace(/\s/g, ''));
      await sender.locator('button[type="submit"]:visible').click();
      await expect(accept).toBeVisible({ timeout: 10000 });
    };
    await match();
    await sender.getByRole('button', { name: 'Cancel transfer' }).click();
    await expect(receiver.getByText('The sender cancelled the transfer.')).toBeVisible();
    await expect(sender.getByText(/You cancelled the transfer/)).toBeVisible();
    await receiver.getByRole('button', { name: 'Retry' }).click();
    await match();
    await receiver.evaluate(() => {
      window.showSaveFilePicker = async () => { throw new DOMException('Dismissed', 'AbortError'); };
    });
    await accept.click();
    await expect(receiver.getByText('You cancelled the transfer.')).toBeVisible();
    await expect(sender.getByText(/The receiver cancelled the transfer/)).toBeVisible();
    await expect(sender.getByText(/You cancelled the transfer/)).toHaveCount(0);
    await expect(receiver.getByText(/Connection Notice|Control channel failed/)).toHaveCount(0);
  });

  for (const actor of ['sender', 'legacy sender', 'receiver']) {
    test(actor + ' cancellation during a transfer identifies who stopped it on both screens', async ({ browser }) => {
      const sender = await (await browser.newContext()).newPage();
      const receiver = await (await browser.newContext()).newPage();
      await Promise.all([sender.goto('/send'), receiver.goto('/receive')]);
      const display = receiver.getByTestId('receive-code');
      await expect(display).toHaveText(/\d{3} \d{3}/);
      const original = await display.innerText();
      // Hold the second read so the transfer stays in progress until the click.
      await sender.evaluate(() => {
        const read = Blob.prototype.arrayBuffer;
        let blocks = 0;
        Blob.prototype.arrayBuffer = function () {
          if (this.size === 1024 * 1024 && ++blocks === 2) {
            return new Promise(resolve => { window.resumeRead = () => resolve(read.call(this)); });
          }
          return read.call(this);
        };
      });
      await sender.setInputFiles('input[type="file"]', {
        name: 'cancel.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2 * 1024 * 1024),
      });
      await sender.locator('input[maxlength="6"]:visible').fill(original.replace(/\s/g, ''));
      await sender.locator('button[type="submit"]:visible').click();
      await receiver.getByTestId('receive-accept-btn').click();
      await expect(receiver.getByText('Receiving files...')).toBeVisible();
      await sender.waitForFunction(() => !!window.resumeRead);
      if (actor !== 'receiver') {
        // Exercise the signaling fallback if the last control message is lost.
        await sender.evaluate(legacy => {
          const peer = [...window.__activePeerManagers][0];
          const channel = peer.controlChannel;
          const send = channel.send.bind(channel);
          channel.send = message => { if (JSON.parse(message).type !== 'cancel') send(message); };
          if (legacy) {
            // Older clients omit the reason, so the server sends peer.left/removed.
            const client = peer.signalingClient;
            const remove = client.removeReceiver.bind(client);
            client.removeReceiver = id => remove(id);
          }
        }, actor === 'legacy sender');
        await sender.getByRole('button', { name: 'Cancel transfer' }).click();
        await expect(sender.getByText(/You cancelled the transfer/)).toBeVisible();
        await expect(receiver.getByText('The sender cancelled the transfer.')).toBeVisible();
        await expect(receiver.getByText(/Sender disconnected|Connection Notice/)).toHaveCount(0);
        await receiver.getByRole('button', { name: 'Retry' }).click();
      } else {
        await receiver.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(receiver.getByText('You cancelled the transfer.')).toBeVisible();
        await expect(sender.getByText(/The receiver cancelled the transfer/)).toBeVisible();
      }
      await sender.evaluate(() => window.resumeRead());
      await expect(display).toHaveText(/\d{3} \d{3}/);
      await expect(display).not.toHaveText(original);
      for (const page of [sender, receiver]) {
        await expect.poll(() => page.evaluate(() => window.__activePeerManagers.size)).toBe(0);
        await expect(page.getByText(/Connection Notice|Control channel failed|Transfer Complete/)).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
      }
    });
  }

  test('single file transfer streams and completes end-to-end between two browser tabs', async ({ browser }) => {
    // 1. Receiver tab
    const receiverContext = await browser.newContext();
    const receiverPage = await receiverContext.newPage();
    await receiverPage.goto('/receive');

    const codeDisplay = receiverPage.getByTestId('receive-code');
    await expect(codeDisplay).toBeVisible({ timeout: 10000 });
    // Wait until code is generated (not '------')
    await expect(codeDisplay).not.toHaveText(/------/, { timeout: 10000 });
    const code = (await codeDisplay.innerText()).replace(/\s+/g, '');
    expect(code).toMatch(/^\d{6}$/);

    // 2. Sender tab
    const senderContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    await senderPage.addInitScript(installTransferProbe);
    const metrics = [];
    senderPage.on('console', message => {
      const prefix = 'OnShare metrics ';
      if (message.text().startsWith(prefix)) metrics.push(JSON.parse(message.text().slice(prefix.length)));
    });
    await senderPage.goto('/send');

    // Select single file
    const fileInput = senderPage.locator('input[type="file"]');
    const fileContent = 'A'.repeat(1024 * 1024);
    await fileInput.setInputFiles({
      name: 'report-2026.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(fileContent),
    });

    await expect(senderPage.locator('text=Total Files:')).toBeVisible();
    await expect(senderPage.locator('text=report-2026.txt')).toBeVisible();

    // Enter receiver code
    const senderCodeInput = senderPage.locator('input[type="text"][maxLength="6"]:visible');
    await senderCodeInput.fill(code);
    await senderPage.locator('button[type="submit"]:visible').click();

    // 3. Receiver receives manifest and accepts transfer
    await expect(receiverPage.locator('text=1 file')).toBeAttached({ timeout: 10000 });
    
    // Tap Accept Transfer
    await receiverPage.locator('button:has-text("Accept")').first().click({ force: true });

    // 4. File streams across WebRTC data channel
    // Receiver shows transfer complete
    await expect(receiverPage.locator('text=Transfer Complete')).toBeVisible({ timeout: 15000 });

    // Sender's status updates to 100%
    await expect(senderPage.getByText('100%', { exact: true })).toBeVisible({ timeout: 15000 });
    expect(metrics.at(-1)).toMatchObject({
      status: 'completed', receivedMiB: 1, unconfirmedKiB: 0,
    });
    expect(metrics.at(-1).frameBytes).toBeLessThan(fileContent.length / 10);
    console.info('1 MiB repeated text, data channel bytes:', metrics.at(-1).frameBytes);
    expect(JSON.stringify(metrics)).not.toContain('report-2026.txt');

    await receiverContext.close();
    await senderContext.close();
  });

  test('only transfers the latest accepted file selection', async ({ browser }) => {
    const receiver = await (await browser.newContext()).newPage();
    await receiver.goto('/receive');
    const display = receiver.getByTestId('receive-code');
    await expect(display).toHaveText(/\d/);
    const code = (await display.innerText()).replace(/\s+/g, '');
    const sender = await (await browser.newContext()).newPage();
    await sender.goto('/send');
    const file = name => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) });
    const input = sender.locator('input[type="file"]');
    await input.setInputFiles(file('removed.txt'));
    await sender.locator('input[type="text"][maxLength="6"]:visible').fill(code);
    await sender.locator('button[type="submit"]:visible').click();
    await expect(receiver.locator('text=1 file')).toBeVisible();
    await input.setInputFiles(file('keep.txt'));
    await expect(receiver.locator('text=2 files')).toBeVisible();
    await sender.getByText('removed.txt', { exact: true }).locator('../..').locator('button').click();
    await expect(receiver.locator('text=1 file')).toBeVisible();
    const download = receiver.waitForEvent('download');
    await receiver.getByTestId('receive-accept-btn').click();
    const result = await download;
    expect(result.suggestedFilename()).toBe('keep.txt');
    const chunks = [];
    for await (const chunk of await result.createReadStream()) chunks.push(chunk);
    expect(Buffer.concat(chunks).toString()).toBe('keep.txt');
    await expect(sender.getByText('100%', { exact: true })).toBeVisible();
  });

  test('multi-file transfer streams live fflate zip archive and completes end-to-end', async ({ browser }) => {
    // 1. Receiver tab
    const receiverContext = await browser.newContext();
    const receiverPage = await receiverContext.newPage();
    await receiverPage.goto('/receive');

    const codeDisplay = receiverPage.getByTestId('receive-code');
    await expect(codeDisplay).toBeVisible({ timeout: 10000 });
    await expect(codeDisplay).not.toHaveText(/------/, { timeout: 10000 });
    const code = (await codeDisplay.innerText()).replace(/\s+/g, '');

    // 2. Sender tab
    const senderContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    await senderPage.goto('/send');

    // Select multiple files
    const fileInput = senderPage.locator('input[type="file"]');
    await fileInput.setInputFiles([
      {
        name: 'document.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('Mock PDF Content for Multi-file Test'),
      },
      {
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Meeting notes for multi-file zip test'),
      },
    ]);

    await expect(senderPage.locator('text=Total Files:')).toBeVisible();
    await expect(senderPage.locator('text=document.pdf')).toBeVisible();
    await expect(senderPage.locator('text=notes.txt')).toBeVisible();

    // Enter receiver code
    const senderCodeInput = senderPage.locator('input[type="text"][maxLength="6"]:visible');
    await senderCodeInput.fill(code);
    await senderPage.locator('button[type="submit"]:visible').click();

    // 3. Receiver sees manifest with 2 files and accepts
    await expect(receiverPage.locator('text=2 files')).toBeAttached({ timeout: 10000 });

    // Tap Accept Transfer
    await receiverPage.locator('button:has-text("Accept")').first().click({ force: true });

    // 4. Multi-file zip streams across WebRTC data channel
    // Receiver shows transfer complete
    await expect(receiverPage.locator('text=Transfer Complete')).toBeVisible({ timeout: 15000 });

    // Sender's status updates to 100%
    await expect(senderPage.getByText('100%', { exact: true })).toBeVisible({ timeout: 15000 });

    await receiverContext.close();
    await senderContext.close();
  });

  test('live text session synchronizes bi-directionally with Yjs and enforces edit permissions', async ({ browser }) => {
    test.setTimeout(60000);
    // 1. Receiver tab
    const receiverContext = await browser.newContext();
    const receiverPage = await receiverContext.newPage();
    await receiverPage.goto('/receive');

    const codeDisplay = receiverPage.getByTestId('receive-code');
    await expect(codeDisplay).toBeVisible({ timeout: 10000 });
    await expect(codeDisplay).not.toHaveText(/------/, { timeout: 10000 });
    const code = (await codeDisplay.innerText()).replace(/\s+/g, '');

    // 2. Sender tab on /text
    const senderContext = await browser.newContext();
    const senderPage = await senderContext.newPage();
    await senderPage.goto('/text');

    // Sender writes initial text
    const senderEditor = senderPage.locator('textarea');
    await senderEditor.fill('Hello from sender live text!');

    // Sender enters receiver code
    const senderCodeInput = senderPage.locator('input[type="text"][maxLength="6"]:visible');
    await senderCodeInput.fill(code);
    await senderPage.locator('button[type="submit"]:visible').click();

    // 3. Receiver receives text share request
    await expect(receiverPage.locator('text=Text Session')).toBeAttached({ timeout: 10000 });

    // Tap Join Text Session
    await receiverPage.locator('button:has-text("Accept")').first().click({ force: true });

    // 4. Receiver sees live text screen with sender content synced
    const receiverEditor = receiverPage.locator('textarea');
    await expect(receiverEditor).toBeVisible({ timeout: 10000 });
    await expect(receiverEditor).toHaveValue('Hello from sender live text!', { timeout: 10000 });

    // 5. Receiver edits text and sender sees updates live
    await receiverEditor.fill('Hello from sender live text! Appended by receiver.');
    await expect(senderEditor).toHaveValue('Hello from sender live text! Appended by receiver.', { timeout: 5000 });

    // 6. Sender toggles edit off (TX-2)
    const allowEditToggle = senderPage.locator('input[type="checkbox"]');
    await allowEditToggle.uncheck();

    // Receiver's editor becomes disabled
    await expect(receiverEditor).toBeDisabled({ timeout: 5000 });
    await allowEditToggle.check();
    await expect(receiverEditor).toBeEnabled();
    await receiverEditor.fill('After permissions changed');
    await expect(senderEditor).toHaveValue('After permissions changed');
    await senderContext.close();
    await expect(receiverPage.getByText(/Sender disconnected. You can still copy/)).toBeVisible({ timeout: 35000 });
    await expect(receiverEditor).toBeDisabled();
    await expect(receiverEditor).toHaveValue('After permissions changed');
    await receiverPage.getByRole('button', { name: 'New session' }).click();
    await expect(receiverEditor).toBeEnabled();
    await expect(receiverEditor).toHaveValue('');
    await receiverContext.close();
  });
});

