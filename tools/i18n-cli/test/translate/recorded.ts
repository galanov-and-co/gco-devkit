/**
 * The recorded lockfile (phase-9-translate.md step 16, "Quality checks"): recorded from the step 13 code before any
 * quality check existed, and compared byte for byte ever since, so neither the checks while they were in the tool
 * (behind an absent flag) nor their removal (decisions.md PD-131) changed a byte. The run covers Tier 0 (fr), Tier 1 (uz, and uz-Cyrl by table), Tier 3 (ace, gn, with
 * language-ID), an option-C retry, the pseudo-locales and a go-ahead ledger; its go-ahead id is fixed and the fake is
 * deterministic, so the bytes are. A change to the brief's wording moves only the ledger's input token estimates; it
 * is re-recorded then, with every other byte unchanged (the maxLength code-point wording, phase-12-drill.md step 1).
 * A change to a transliteration table moves only its language's `derived` hashes, and is re-recorded the same way
 * (uz-Cyrl after the ts-before-i fix). A change to the registry's languages moves only the resolved sets' hash, and is
 * re-recorded the same way (decisions.md PD-133's 20 exclusions). A new committed sync output adds only its own line
 * to `files`, and is re-recorded the same way (a frontend's `src/i18n/catalog.ts`). The fixture stands for a lock
 * written under the row labels `high-intelligence` and `max-intelligence`, which a lock keeps, so the run is recorded
 * on cells labelled with them.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import type { Cell, ReviewItem, ReviewRequest } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import type { RunOptions } from '../../src/translate/run.js';
import { copyFixture, FIXTURES, runSync } from '../helpers.js';
import { CELLS, fakeLid, KEEP, RETRY } from './prompts.js';

export const NO_QUALITY_CHECKS_LOCK = path.join(FIXTURES, '..', 'locks', 'tier3-no-quality-checks.translate.lock');

/** `cells` under the row label the fixture was recorded with. */
const labelled = (cells: { readonly translator: Cell; readonly reviewer: Cell }, row: string) => ({ translator: { ...cells.translator, row }, reviewer: { ...cells.reviewer, row } });

/** The recorded run: gn's home.greeting disputed on the default row, passed on the retry row. */
export async function recordedRun(extra: Partial<RunOptions> = {}): Promise<string> {
  const root = copyFixture('tier3');
  runSync(root);
  const review = (item: ReviewItem, request: ReviewRequest) =>
    request.language === 'gn' && item.key === 'home.greeting' && request.cell.row === 'high-intelligence'
      ? { key: item.key, result: 'corrected' as const, message: item.translation, reason: 'stiff' }
      : { key: item.key, result: 'pass' as const };
  await translate(root, {
    client: fakeClient({ keep: KEEP, review }),
    cells: labelled(CELLS, 'high-intelligence'),
    retry: labelled(RETRY, 'max-intelligence'),
    lid: fakeLid(),
    spend: { goAhead: 'fixture-go-ahead', maxCalls: 100, maxOutputTokens: 1_000_000 },
    ...extra,
  });
  return readFileSync(path.join(root, LOCK_FILE), 'utf8');
}
