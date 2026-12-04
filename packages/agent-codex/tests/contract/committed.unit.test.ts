// What this package commits of a vendor's answers (tests/contract/recordings, tests/fixtures) holds no residue: the
// core's scrubber finds none in any of it (its tests/contract/scrub.ts).
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { VERSION, findResidue, scrub } from '../../../agent/tests/contract/scrub.js';

describe('the committed captures', () => {
  it.each(['contract/recordings', 'fixtures'])(
    'hold no residue in any JSON under tests/%s',
    (dir) => {
      const root = join(import.meta.dirname, '..', dir);
      const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
        f.endsWith('.json'),
      );
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(findResidue(JSON.parse(readFileSync(join(root, file), 'utf8'))), file).toEqual([]);
      }
    },
  );

  // Codex runs in this package's root when it records: its scrubber names that root `<package>`, wherever the checkout
  // is, so no capture holds a checkout's path under a home.
  it('hold this package’s root as <package>, under no home', () => {
    expect(scrub(`cwd ${resolve(import.meta.dirname, '../..')}/tests`)).toBe('cwd <package>/tests');
    for (const dir of ['contract/recordings', 'fixtures']) {
      const root = join(import.meta.dirname, '..', dir);
      for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
        f.endsWith('.json'),
      ))
        expect(readFileSync(join(root, file), 'utf8'), file).not.toMatch(
          /<home>[^"\s]*\/packages\//,
        );
    }
  });

  it('hold the version placeholder in every initialize request of every Codex recording', () => {
    const root = join(import.meta.dirname, 'recordings/codex');
    const sent = (value: unknown): unknown[] => {
      if (Array.isArray(value)) return value.flatMap(sent);
      if (typeof value !== 'object' || value === null) return [];
      return Object.entries(value).flatMap(([name, inner]) =>
        name === 'clientInfo' ? [(inner as { version?: unknown }).version] : sent(inner),
      );
    };
    const files = readdirSync(root).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const versions = sent(JSON.parse(readFileSync(join(root, file), 'utf8')));
      expect(versions.length, file).toBeGreaterThan(0);
      expect(new Set(versions), file).toEqual(new Set([VERSION]));
    }
  });
});
