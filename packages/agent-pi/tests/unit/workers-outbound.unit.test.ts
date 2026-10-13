// The outbound service of the `workerd` tests keeps one state for the whole run (tests/workers/outbound.ts), so a
// second file that loads frames or reads the log while tests/workers/run.workers.test.ts replays a run breaks
// that run. This reads the files under tests/workers/ to show that no other one names the service.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WORKERS = join(import.meta.dirname, '../workers');
/** The service by its address, written out or by the constant that holds it. */
const NAMES_IT = /replay\.test|\bCONTROL\b/;
/** The files that may: the service itself, its one sender in `workerd`, and the Node case with a service of its own. */
const MAY = ['bundled.integration.test.ts', 'outbound.ts', 'run.workers.test.ts'];

/** The files under tests/workers/ that name the service, of those given as `[path, text]`. */
const naming = (files: readonly (readonly [string, string])[]): string[] =>
  files.filter(([, text]) => NAMES_IT.test(text)).map(([path]) => path);

const files = (readdirSync(WORKERS, { recursive: true }) as string[])
  .filter((path) => path.endsWith('.ts'))
  .sort()
  .map((path) => [path, readFileSync(join(WORKERS, path), 'utf8')] as const);

describe('the outbound service of the workerd tests', () => {
  it('is named by the replayed run’s file alone', () => {
    expect(files.length).toBeGreaterThan(MAY.length);
    expect(naming(files)).toEqual(MAY);
  });

  it.each([
    ['its address', "await fetch('https://replay.test/load', { method: 'POST', body: '[]' });"],
    ['its constant', "import { CONTROL } from '../../../agent/tests/unit/outbound.js';"],
  ])('a second file that names it by %s fails the check', (_, text) => {
    expect(naming([...files, ['zz.workers.test.ts', text]])).toEqual([
      ...MAY,
      'zz.workers.test.ts',
    ]);
  });
});
