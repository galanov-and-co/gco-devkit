import { describe, expect, it } from 'vitest';

import type { ReviewItem, ReviewRequest } from '../../../src/translate/client.js';
import { SPAN_ANSWER } from '../../../src/translate/quality/error-report.js';
import { readJson } from '../../helpers.js';
import { RETRY } from '../prompts.js';
import { both, runOn, synced } from './setup.js';

describe('which calls the quality checks touch', () => {
  it('Tier 0: no spans, no plant; Tier 1: spans, no plant; Tier 3: both; re-reviews and retries carry neither', async () => {
    const root = synced();
    const known = new Set(Object.keys(readJson(root, 'i18n/en.json')));
    // gn's home.greeting is disputed on the default row: it is reviewed again, then retried on max-intelligence.
    const review = (item: ReviewItem, request: ReviewRequest) =>
      request.language === 'gn' && item.key === 'home.greeting' && request.cell.row === 'high-intelligence'
        ? { key: item.key, result: 'corrected' as const, message: item.translation, reason: 'stiff' }
        : { key: item.key, result: 'pass' as const };
    const { client } = await runOn(root, { review }, { quality: both(), retry: RETRY });
    const shape = client.requests.map((r) => [
      r.language,
      r.kind,
      r.cell.row,
      r.kind === 'review' && r.spans === true,
      r.prompt.includes(SPAN_ANSWER),
      r.items.filter((i) => !known.has(i.key)).length,
    ]);
    expect(shape).toEqual([
      ['fr', 'translate', 'high-intelligence', false, false, 0],
      ['fr', 'review', 'high-intelligence', false, false, 0],
      ['uz', 'translate', 'high-intelligence', false, false, 0],
      ['uz', 'review', 'high-intelligence', true, true, 0],
      ['ace', 'translate', 'high-intelligence', false, false, 3],
      ['ace', 'review', 'high-intelligence', true, true, 3],
      ['gn', 'translate', 'high-intelligence', false, false, 3],
      ['gn', 'review', 'high-intelligence', true, true, 3],
      ['gn', 'review', 'high-intelligence', false, false, 0],
      ['gn', 'translate', 'max-intelligence', false, false, 0],
      ['gn', 'review', 'max-intelligence', false, false, 0],
    ]);
  });
});
