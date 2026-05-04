import type { LogFields } from './types.js';

// Event names are intentionally unrestricted at type level.
export type EventName<S extends string> = S;

// Typed logger function: consistent event contract with optional structured fields.
export type LogFn = <S extends string>(event: EventName<S>, fields?: LogFields) => void;

// Central writer keeps one payload shape across all log levels.
function write(level: 'debug' | 'info' | 'warn' | 'error', event: string, fields: LogFields = {}): void {
  // Reserve canonical fields so caller payload cannot override them.
  const payload = { ...fields, event, level };
  switch (level) {
    case 'debug':
      console.debug(payload);
      return;
    case 'info':
      console.info(payload);
      return;
    case 'warn':
      console.warn(payload);
      return;
    case 'error':
      console.error(payload);
      return;
  }
}

export const log: { debug: LogFn; info: LogFn; warn: LogFn; error: LogFn } = {
  debug: (event, fields) => write('debug', event, fields),
  info: (event, fields) => write('info', event, fields),
  warn: (event, fields) => write('warn', event, fields),
  error: (event, fields) => write('error', event, fields),
};
