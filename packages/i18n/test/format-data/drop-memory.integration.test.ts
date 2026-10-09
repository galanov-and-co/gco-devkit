/**
 * A dropped language gives its memory back (gco-devkit#853): `catalogFor` loads every language with workerd format
 * data, formats in each of its sets, drops them all, and loads them again, in a process of its own
 * (`drop-memory-child.ts`, run with `--expose-gc` over the built package).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { writeFormatData } from '../../src/build/format-data.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';

interface Heap {
  languages: number;
  baseline: number;
  loaded: number;
  dropped: number;
  same: boolean;
}

const CHILD = fileURLToPath(new URL('./drop-memory-child.ts', import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), 'i18n-drop-memory-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('dropping add-on languages', () => {
  it(
    'gives back what loading them took, but FormatJS’s per-language residue (under 15%), and a reloaded language formats as before',
    () => {
      writeFormatData(
        LANGUAGES.map((l) => l.code),
        'workerd',
        dir,
      );
      const heap = JSON.parse(execFileSync(process.execPath, ['--expose-gc', CHILD, dir], { encoding: 'utf8' })) as Heap;
      expect(heap.languages).toBe(113);
      const took = heap.loaded - heap.baseline;
      const kept = heap.dropped - heap.baseline;
      // Measured at the change: 28.6 MB taken, 2.7 MB kept.
      expect(took).toBeGreaterThan(10 * 2 ** 20);
      expect(kept / took, `kept ${String(kept)} B of ${String(took)} B`).toBeLessThan(0.15);
      expect(heap.same).toBe(true);
    },
    WALK_TIMEOUT_MS,
  );
});
