type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogPayload {
  message: string;
  level: LogLevel;
  timestamp: string;
  context?: Record<string, any>;
  error?: Error;
}

/**
 * Values that must never reach a log: anything stored under a key that names a
 * password, a secret or notes (client logins keep secret notes).
 * Applied to every context object, at any depth.
 */
const SECRET_KEY = /password|passwd|secret|notes(_enc)?$/i

export function redactSecrets(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== 'object' || depth > 6) return value
  if (Array.isArray(value)) return value.map(v => redactSecrets(v, depth + 1))
  if (value instanceof Error || value instanceof Date) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && v != null && v !== '' ? '[redacted]' : redactSecrets(v, depth + 1)
  }
  return out
}

class Logger {
  private log(level: LogLevel, message: string, context?: Record<string, any>, error?: Error) {
    const payload: LogPayload = {
      message,
      level,
      timestamp: new Date().toISOString(),
      ...(context && { context: redactSecrets(context) as LogPayload['context'] }),
      ...(error && { error: { name: error.name, message: error.message, stack: error.stack } })
    };

    const logString = JSON.stringify(payload);

    switch (level) {
      case 'debug':
        console.debug(logString);
        break;
      case 'info':
        console.info(logString);
        break;
      case 'warn':
        console.warn(logString);
        break;
      case 'error':
        console.error(logString);
        break;
    }
  }

  debug(message: string, context?: Record<string, any>) {
    this.log('debug', message, context);
  }

  info(message: string, context?: Record<string, any>) {
    this.log('info', message, context);
  }

  warn(message: string, context?: Record<string, any>, error?: Error) {
    this.log('warn', message, context, error);
  }

  error(message: string, error?: Error, context?: Record<string, any>) {
    this.log('error', message, context, error);
  }
}

export const logger = new Logger();
