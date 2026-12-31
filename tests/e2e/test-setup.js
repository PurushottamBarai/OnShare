function initializeBrowser(workerIndex) {
  window.__TEST_WORKER_INDEX__ = workerIndex;
  window.__activePeerManagers = new Set();
  window.__activeTextSessions = new Set();
  // Headless Chromium cancels native pickers. Exercise the browser download
  // path here. Disk writes and cancellation have dedicated sink tests.
  delete window.showSaveFilePicker;
  try {
    localStorage.setItem('onshare-consent', 'accepted');
  } catch {
    // Some contexts disable storage.
  }
}

export async function setupWorkerContext({ browser, context, request }, testInfo) {
  const workerIndex = testInfo != null ? String(testInfo.workerIndex) : (process.env.TEST_WORKER_INDEX || '0');
  process.env.TEST_WORKER_INDEX = workerIndex;

  if (context) {
    try {
      await context.addInitScript(initializeBrowser, workerIndex);
    } catch {
      // Ignore init script failure
    }
  }
  if (browser && !browser.__workerWrapped) {
    browser.__workerWrapped = true;
    const originalNewContext = browser.newContext.bind(browser);
    browser.newContext = async (options = {}) => {
      const currentWorkerIndex = process.env.TEST_WORKER_INDEX || '0';
      const merged = {
        ...options,
        extraHTTPHeaders: {
          ...options.extraHTTPHeaders,
          'x-test-worker-index': currentWorkerIndex,
        },
      };
      const ctx = await originalNewContext(merged);
      await ctx.addInitScript(initializeBrowser, currentWorkerIndex);
      return ctx;
    };
  }
  if (request) {
    try {
      await request.get(`http://127.0.0.1:8787/test/reset-limiter?workerIndex=${workerIndex}`);
    } catch {
      // Ignore network failure when resetting limiter
    }
  }
}
