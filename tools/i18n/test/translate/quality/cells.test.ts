import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { emptyLock, readLock, serializeLock } from '../../../src/lock/format.js';
import type { Entry, Lock } from '../../../src/lock/format.js';
import { importLock } from '../../../src/lock/import.js';
import { LOCK_FILE } from '../../../src/product.js';
import type { ReviewItem } from '../../../src/translate/client.js';
import { errorScore, totalsOf } from '../../../src/translate/quality/error-report.js';
import { countsOf, plantCounts } from '../../../src/translate/quality/plants.js';
import { countingCells } from '../../../src/translate/qualify.js';
import { readJson, writeJson } from '../../helpers.js';
import { FABLE, OPUS, RETRY } from '../prompts.js';
import { both, lockOf, runOn, synced } from './setup.js';

type English = Record<string, { message: string; context: string }>;
const cellOf = ({ row, provider, model }: { row: string; provider: string; model: string }) => ({ row, provider, model });
const minor = { severity: 'minor', category: 'style', span: '' };
/** Every first review puts one minor span on each item, and passes it. */
const spanning = (item: ReviewItem) => ({ key: item.key, result: 'pass' as const, errors: [minor] });

function change(root: string, keys: readonly string[]): void {
  const en = readJson<English>(root, 'i18n/en.json');
  for (const key of keys) (en[key] as { message: string }).message = `${(en[key] as { message: string }).message} Now.`;
  writeJson(root, 'i18n/en.json', en);
}

describe('the quality checks keep their totals per translator cell', () => {
  it('a run on another cell adds a second entry and leaves the first byte-identical; a minority cell counts; a cell with no current translation does not; the same cell adds to its entry', async () => {
    const root = synced();
    await runOn(root, { review: spanning }, { quality: both(), only: ['gn'] });
    const before = lockOf(root);
    const [scoreEntry] = totalsOf(before, 'gn');
    const [plantEntry] = countsOf(before, 'gn');
    expect(scoreEntry).toMatchObject(cellOf(OPUS));

    // One key again, on another cell (as `--category max-intelligence` runs it): a minority of the current translations.
    change(root, ['home.title']);
    await runOn(root, { review: spanning }, { quality: both(), only: ['gn'], cells: RETRY });
    const after = lockOf(root);
    expect(totalsOf(after, 'gn').map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    expect(countsOf(after, 'gn').map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    expect(JSON.stringify(totalsOf(after, 'gn')[0])).toBe(JSON.stringify(scoreEntry));
    expect(JSON.stringify(countsOf(after, 'gn')[0])).toBe(JSON.stringify(plantEntry));
    expect(errorScore(after, 'gn')?.cells.map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    expect(plantCounts(after, 'gn')?.cells.map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    expect(plantCounts(after, 'gn')).toMatchObject({ missed: 4 });

    // Every key again on the default cell: FABLE produced none of the current translations, so its entry, kept, counts nothing.
    change(root, Object.keys(before.entries['gn'] ?? {}).filter((k) => before.entries['gn']?.[k]?.kind === 'model'));
    await runOn(root, { review: spanning }, { quality: both(), only: ['gn'] });
    const last = lockOf(root);
    expect(totalsOf(last, 'gn').map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    expect(errorScore(last, 'gn')?.cells.map(cellOf)).toEqual([cellOf(OPUS)]);
    expect(plantCounts(last, 'gn')).toMatchObject({ missed: 6, cells: [{ ...cellOf(OPUS), missed: 6 }] });
    expect(totalsOf(last, 'gn')[0]).toMatchObject({ points: 10, minor: 10 });
  });

  it('a key whose current translation came from an option-C retry makes the retry\'s cell count', () => {
    const entry = (translator: typeof OPUS): Entry => ({ source: 's', value: 'v', kind: 'model', translator: cellOf(translator) });
    const list = [
      { ...cellOf(OPUS), points: 1, words: 10 },
      { ...cellOf(FABLE), points: 3, words: 10 },
    ];
    expect(countingCells(list, { a: entry(OPUS), b: entry(OPUS) }).map(cellOf)).toEqual([cellOf(OPUS)]);
    expect(countingCells(list, { a: entry(OPUS), b: entry(FABLE) }).map(cellOf)).toEqual([cellOf(OPUS), cellOf(FABLE)]);
    const lock: Lock = emptyLock();
    lock.entries['gn'] = { a: entry(OPUS), b: entry(FABLE) };
    lock.languages['gn'] = { keys: 2, failing: 0, 'error-reports': list };
    expect(errorScore(lock, 'gn')).toMatchObject({ points: 4, words: 20, score: 20 });
  });
});

describe('lock import', () => {
  it('from a plants run carries the score and no plant counts', async () => {
    const root = synced();
    await runOn(root, { review: spanning }, { quality: both(), only: ['gn'] });
    expect(Object.keys(lockOf(root).ledger)).toEqual(['plants:gn']);
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-import-'));
    try {
      const into = path.join(dir, 'translate.lock');
      writeFileSync(into, serializeLock(emptyLock()));
      const from = path.join(dir, 'from.lock');
      copyFileSync(path.join(root, LOCK_FILE), from);
      importLock(from, into);
      const imported = readLock(into);
      expect(imported.languages['gn']?.['error-reports']).toEqual(lockOf(root).languages['gn']?.['error-reports']);
      expect(imported.ledger).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
