import { Sentry } from './sentry';

type LogLevel = 'debug' | 'info' | 'warning' | 'error';

/**
 * Structured log wrapper (design §5.16). In-app logging has no aggregation
 * target, so each call becomes a Sentry breadcrumb (context attached to the
 * next crash) and, in dev, prints to the console. Use this instead of bare
 * `console.*` so production failures carry a trail.
 */
function log(level: LogLevel, message: string, data?: Record<string, unknown>): void {
  Sentry.addBreadcrumb({ level, message, data });
  if (__DEV__) {
    const line = data ? `${message} ${JSON.stringify(data)}` : message;
    if (level === 'error') console.error(line);
    else if (level === 'warning') console.warn(line);
    else console.log(line);
  }
}

export const logger = {
  debug: (message: string, data?: Record<string, unknown>) => log('debug', message, data),
  info: (message: string, data?: Record<string, unknown>) => log('info', message, data),
  warn: (message: string, data?: Record<string, unknown>) => log('warning', message, data),
  error: (message: string, data?: Record<string, unknown>) => log('error', message, data),
};
