// What this package commits of a vendor's answers and of Pi's transcripts (tests/contract/recordings, tests/fixtures)
// holds no residue: the core's scrubber finds none in any of it (its tests/contract/scrub.ts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ENCRYPTED, findResidue } from '../../../agent/tests/contract/scrub.js';

describe('the committed captures', () => {
  it.each(['contract/recordings', 'fixtures'])(
    'hold no residue in any JSON or JSONL under tests/%s',
    (dir) => {
      const root = join(import.meta.dirname, '..', dir);
      const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
        /\.jsonl?$/.test(f),
      );
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const text = readFileSync(join(root, file), 'utf8');
        const values = file.endsWith('.jsonl')
          ? text
              .split('\n')
              .filter((line) => line !== '')
              .map((line) => JSON.parse(line) as unknown)
          : [JSON.parse(text) as unknown];
        for (const value of values) expect(findResidue(value), file).toEqual([]);
      }
    },
  );

  it('hold only the placeholder for a vendor’s encrypted reasoning in every Pi recording', () => {
    const held = /reasoning\.encrypted\\*",\s*\\*"data\\*":\s*\\*"([^"\\]*)/g;
    let items = 0;
    const root = join(import.meta.dirname, 'recordings/pi');
    for (const file of readdirSync(root).filter((f) => f.endsWith('.json'))) {
      const text = readFileSync(join(root, file), 'utf8');
      const values = [...text.matchAll(held)].map((match) => match[1]);
      // Every item was read: none holds its value in another place or order.
      expect(values.length, file).toBe(text.split('reasoning.encrypted').length - 1);
      expect(
        [...new Set(values)].filter((value) => value !== ENCRYPTED),
        file,
      ).toEqual([]);
      items += values.length;
    }
    expect(items).toBeGreaterThan(20);
  });
});
