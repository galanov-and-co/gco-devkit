type Level = 'warn' | 'error';

/** One structured line in the edge log shape `{ event, level, ...fields }`. */
export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = { ...fields, event, level };
  if (level === 'error') {
    console.error(line);
  } else {
    console.warn(line);
  }
}

/** An error as fields a log line can carry. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { error: error.message, errorName: error.name };
  }
  return { error: String(error) };
}
