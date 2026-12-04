/**
 * Which sets each runtime loads FormatJS data for, per registry language, pinned in `formatjs-sets.json`: the browser
 * module (`browserFormatDataSets`), the Worker's file (`formatDataSets(tag, 'workerd')`) and the Node build
 * (`loadFormatData`, `formatDataSets(tag, 'node')`). A re-probe, a registry edit or a routing change that moves any
 * of them fails here, naming the language, the runtime and the set (decisions.md decision 83); a move that is meant
 * is written into the list in the same change.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { browserFormatDataSets } from '../../src/build/format-data.js';
import { formatDataSets } from '../../src/registry/format-data-sets.js';
import { LANGUAGES } from '../../src/registry/languages.js';
import { FORMAT_DATA_SETS } from '../../src/registry/sets.js';
import type { FormatDataSet } from '../../src/registry/sets.js';

const RUNTIMES = {
  browser: (code: string) => browserFormatDataSets(code),
  workerd: (code: string) => formatDataSets(code, 'workerd'),
  node: (code: string) => formatDataSets(code, 'node'),
} as const;
type Runtime = keyof typeof RUNTIMES;

const pinned = JSON.parse(readFileSync(new URL('./formatjs-sets.json', import.meta.url), 'utf8')) as Record<
  string,
  Record<Runtime, readonly FormatDataSet[]>
>;

describe('the sets each runtime loads FormatJS data for', () => {
  it('are the committed ones, for every registry language', () => {
    expect(Object.keys(pinned)).toEqual(LANGUAGES.map((l) => l.code));
    const moved: string[] = [];
    for (const { code } of LANGUAGES) {
      for (const [runtime, sets] of Object.entries(RUNTIMES) as [Runtime, (code: string) => readonly FormatDataSet[]][]) {
        const live = sets(code);
        for (const set of FORMAT_DATA_SETS) {
          const was = pinned[code]?.[runtime].includes(set) ?? false;
          if (live.includes(set) !== was) moved.push(`${code} ${runtime} ${set}: ${was ? 'no longer loads' : 'now loads'} FormatJS data`);
        }
      }
    }
    expect(moved).toEqual([]);
  });
});
