const isDev = Boolean(import.meta.env?.DEV);
const isTest = import.meta.env?.MODE === 'test';

const LOG_LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const defaultLevel = isDev && !isTest ? 'debug' : 'warn';
const configuredLevel = String(import.meta.env?.VITE_LOG_LEVEL || defaultLevel).toLowerCase();
const threshold = LOG_LEVELS[configuredLevel] ?? LOG_LEVELS[defaultLevel];

function shouldLog(level) {
  return LOG_LEVELS[level] >= threshold;
}

function normalizeError(error) {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  return { message: String(error) };
}

function buildPayload(level, scope, message, error, context) {
  return {
    level,
    scope,
    message,
    timestamp: new Date().toISOString(),
    ...(error ? { error: normalizeError(error) } : {}),
    ...(context ? { context } : {}),
  };
}

function report(payload) {
  if (
    typeof window !== 'undefined' &&
    typeof window.__onshareErrorReporter === 'function'
  ) {
    try {
      window.__onshareErrorReporter(payload);
    } catch {
      // A monitoring hook must never break the application path it observes.
    }
  }
}

export function createLogger(scope) {
  return {
    debug(message, ...args) {
      if (shouldLog('debug')) {
        console.info(`[${scope}] ${message}`, ...args);
      }
    },
    info(message, ...args) {
      if (shouldLog('info')) {
        console.info(`[${scope}] ${message}`, ...args);
      }
    },
    warn(message, error, context) {
      if (!shouldLog('warn')) return;
      console.warn(`[${scope}] ${message}`, error || '', context || '');
      report(buildPayload('warn', scope, message, error, context));
    },
    error(message, error, context) {
      if (!shouldLog('error')) return;
      console.error(`[${scope}] ${message}`, error || '', context || '');
      report(buildPayload('error', scope, message, error, context));
    },
  };
}
