function isProduction() {
  return typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
}

function normalizeError(error) {
  if (error instanceof Error) {
    return { name: error.name, message: error.message, stack: error.stack };
  }
  if (error === undefined) {
    return undefined;
  }
  return { message: String(error) };
}

function write(level, scope, message, error, context) {
  const entry = {
    level,
    scope,
    message,
    timestamp: new Date().toISOString(),
    ...(context ? { context } : {}),
    ...(error !== undefined ? { error: normalizeError(error) } : {}),
  };

  const args = isProduction()
    ? [JSON.stringify(entry)]
    : [`[${scope}] ${message}`, error || '', context || ''];

  if (level === 'error') {
    console.error(...args);
  } else if (level === 'warn') {
    console.warn(...args);
  } else {
    console.info(...args);
  }
}

export function createLogger(scope) {
  return {
    debug(message, context) {
      if (!isProduction()) {
        write('debug', scope, message, undefined, context);
      }
    },
    info(message, context) {
      write('info', scope, message, undefined, context);
    },
    warn(message, error, context) {
      write('warn', scope, message, error, context);
    },
    error(message, error, context) {
      write('error', scope, message, error, context);
    },
  };
}
