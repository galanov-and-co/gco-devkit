type Level = 'info' | 'warn' | 'error';

/**
 * One structured line in the edge log shape `{ event, level, ...fields }`. Through `console`, not
 * `@galanov-and-co/workers-logging`: the package depends on nothing at runtime but the Workers types.
 */
export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = { ...fields, event, level };
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

/** An error as fields a log line can carry. */
export function errorFields(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return { error: error.message, errorName: error.name };
  }
  try {
    return { error: String(error) };
  } catch {
    // A value with no string form, such as `Object.create(null)`.
    return { error: Object.prototype.toString.call(error) };
  }
}
