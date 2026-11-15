import { describe, expect, it } from 'vitest';

import { ownedPreviewPids } from './preview-pids.js';

const DIR = '/var/folders/x/T/cga-acceptance-a/full-create-b/acceptance-app/frontend/main';
const REAL = `/private${DIR}`;
const OTHER = '/var/folders/x/T/cga-acceptance-z/full-create-y/acceptance-app/frontend/main';
const NODE = '/opt/node/bin/node';
const ASTRO = `${DIR}/node_modules/astro/bin/astro.mjs`;

/** A `ps -axww -o pid=,command=` listing of the given lines. */
const ps = (...lines: string[]): string => lines.map((l) => `  ${l}`).join('\n') + '\n';

describe('ownedPreviewPids', () => {
  it('matches a foreground preview by its --root, in either path form', () => {
    expect(
      ownedPreviewPids(
        ps(`101 ${NODE} ${ASTRO} preview --port 4321 --host 127.0.0.1 --root ${DIR}`),
        [DIR, REAL],
        [],
      ),
    ).toEqual(['101']);
    expect(
      ownedPreviewPids(ps(`102 ${NODE} ${ASTRO} preview --root ${REAL}`), [DIR, REAL], []),
    ).toEqual(['102']);
    expect(ownedPreviewPids(ps(`103 ${NODE} ${ASTRO} preview --root=${DIR}/`), [DIR], [])).toEqual([
      '103',
    ]);
  });

  it('matches a daemon its command line does not name, through the lock', () => {
    expect(ownedPreviewPids(ps(`201 ${NODE} ${ASTRO} preview`), [DIR, REAL], [201])).toEqual([
      '201',
    ]);
  });

  it('leaves another directory’s server alone, including one whose path extends this one', () => {
    const listing = ps(
      `301 ${NODE} ${ASTRO} preview --root ${OTHER}`,
      `302 ${NODE} ${ASTRO} preview --root ${DIR}-copy`,
    );
    expect(ownedPreviewPids(listing, [DIR, REAL], [])).toEqual([]);
  });

  it('leaves a preview that is not astro alone, even under this --root', () => {
    expect(
      ownedPreviewPids(
        ps(`601 ${NODE} ${DIR}/node_modules/vite/bin/vite.js preview --root ${DIR}`),
        [DIR],
        [601],
      ),
    ).toEqual([]);
  });

  it('ignores a lock whose pid is no longer an astro preview', () => {
    const listing = ps(`401 /usr/bin/vim notes.txt`, `402 ${NODE} ${ASTRO} dev --root ${DIR}`);
    expect(ownedPreviewPids(listing, [DIR], [401, 402, 499])).toEqual([]);
  });

  it('counts a server once when both its --root and the lock name it', () => {
    expect(
      ownedPreviewPids(ps(`501 ${NODE} ${ASTRO} preview --root ${DIR}`), [DIR], [501]),
    ).toEqual(['501']);
  });
});
