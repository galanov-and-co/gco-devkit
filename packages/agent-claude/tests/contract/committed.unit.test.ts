// What this package commits of a vendor's answers (tests/contract/recordings, tests/fixtures) holds no residue: the
// core's scrubber finds none in any of it (its tests/contract/scrub.ts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { findResidue } from '../../../agent/tests/contract/scrub.js';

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
});
