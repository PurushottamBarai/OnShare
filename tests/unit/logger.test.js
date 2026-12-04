import { describe, it, expect, vi, afterEach } from 'vitest';

async function loadClientLogger(level) {
  vi.resetModules();
  vi.stubEnv('VITE_LOG_LEVEL', level);
  return import('../../apps/web/src/utils/logger.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete window.__onshareErrorReporter;
});

describe('client logger', () => {
  it('suppresses debug and info at warn level', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createLogger } = await loadClientLogger('warn');

    const log = createLogger('Test');
    log.debug('debug');
    log.info('info');
    log.warn('warn');
    log.error('error');

    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('logs debug and info when configured', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { createLogger } = await loadClientLogger('debug');

    const log = createLogger('Test');
    log.debug('debug');
    log.info('info');

    expect(info).toHaveBeenCalledTimes(2);
  });

  it('reports structured warn payloads with error and context', async () => {
    const reporter = vi.fn();
    window.__onshareErrorReporter = reporter;
    const { createLogger } = await loadClientLogger('warn');

    createLogger('Test').warn('failed', new Error('boom'), { id: 1 });

    expect(reporter).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      scope: 'Test',
      message: 'failed',
      error: expect.objectContaining({ name: 'Error', message: 'boom' }),
      context: { id: 1 },
    }));
  });

  it('suppresses console output and reporting at silent level', async () => {
    const reporter = vi.fn();
    window.__onshareErrorReporter = reporter;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createLogger } = await loadClientLogger('silent');

    const log = createLogger('Test');
    log.warn('warn');
    log.error('error');

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(reporter).not.toHaveBeenCalled();
  });
});

describe('server logger', () => {
  it('writes structured JSON in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { createLogger } = await import('../../apps/signaling/src/logger.js');

    createLogger('Test').warn('failed', new Error('boom'), { id: 1 });

    const payload = JSON.parse(warn.mock.calls[0][0]);
    expect(payload).toMatchObject({
      level: 'warn',
      scope: 'Test',
      message: 'failed',
      context: { id: 1 },
      error: expect.objectContaining({ name: 'Error', message: 'boom' }),
    });
  });

  it('suppresses debug output in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { createLogger } = await import('../../apps/signaling/src/logger.js');

    createLogger('Test').debug('debug');

    expect(info).not.toHaveBeenCalled();
  });
});
