import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { fakeClient } from '../../../src/translate/client.js';
import type { ModelClient, Reply, Request, ReviewItem } from '../../../src/translate/client.js';
import { qualityReport } from '../../../src/translate/quality/report.js';
import { translate } from '../../../src/translate/run.js';
import { readJson, writeJson } from '../../helpers.js';
import { CELLS, fakeLid, KEEP } from '../prompts.js';
import { both, POOL, synced } from './setup.js';

type English = Record<string, { message: string; context: string }>;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
const chars = (text: string): number => [...text].length;

describe('the quality report', () => {
  it('holds each first-pass call, each first-reviewed item and each plant, with the English bytes of non-ASCII text and plants', async () => {
    const root = synced();
    const en = readJson<English>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome to Nightale — café';
    writeJson(root, 'i18n/en.json', en);
    const known = new Set(Object.keys(en));
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-report-'));
    dirs.push(dir);
    const file = path.join(dir, 'quality.jsonl');
    // One major span on home.title, a correction of every plant, and a re-review of legal.terms (not reported).
    const review = (item: ReviewItem, request: Request) => {
      if (!known.has(item.key)) return { key: item.key, result: 'corrected' as const, message: `${item.translation}.`, reason: 'meaning' };
      if (item.key === 'legal.terms' && request.kind === 'review' && request.spans === true) return { key: item.key, result: 'corrected' as const, message: item.translation, reason: 'tone', errors: [] };
      return { key: item.key, result: 'pass' as const, errors: item.key === 'home.title' ? [{ severity: 'major', category: 'accuracy', span: item.translation.slice(0, 4) }] : [] };
    };
    const fake = fakeClient({ keep: KEEP, review });
    const replies: { request: Request; reply: Reply }[] = [];
    const client: ModelClient = {
      loggedIn: fake.loggedIn,
      translate: async (r) => {
        const reply = await fake.translate(r);
        replies.push({ request: r, reply });
        return reply;
      },
      review: async (r) => {
        const reply = await fake.review(r);
        replies.push({ request: r, reply });
        return reply;
      },
    };
    await translate(root, { client, cells: CELLS, lid: fakeLid('gn'), only: ['gn'], quality: both({ report: qualityReport(file) }) });
    const records = readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

    const calls = records.filter((r) => r['type'] === 'call');
    expect(replies.map((r) => r.request.kind)).toEqual(['translate', 'review', 'review']);
    expect(calls).toHaveLength(2);
    for (const [i, call] of calls.entries()) {
      const { request, reply } = replies[i] as { request: Request; reply: Reply };
      expect(call).toMatchObject({ kind: request.kind, language: 'gn', outputTokens: reply.outputTokens, responseCharacters: chars(reply.text), plants: 3 });
      expect(call['englishBytes']).toBe(request.items.reduce((n, item) => n + bytes(item.english), 0));
    }
    const translateItems = (replies[0] as { request: Request }).request.items;
    expect(translateItems.some((i) => !known.has(i.key))).toBe(true);
    expect(calls[0]?.['englishBytes']).toBe(translateItems.reduce((n, i) => n + bytes(i.english), 0));
    expect(bytes('Welcome to Nightale — café')).toBeGreaterThan('Welcome to Nightale — café'.length);
    const answered = JSON.parse((replies[1] as { reply: Reply }).reply.text) as { items: { key: string; errors?: unknown }[] };
    expect(calls[1]?.['spanCharacters']).toBe(answered.items.reduce((n, i) => n + (i.errors === undefined ? 0 : chars(JSON.stringify(i.errors))), 0));

    const items = records.filter((r) => r['type'] === 'item');
    expect(items.map((r) => r['key']).sort()).toEqual([...known].filter((k) => k !== 'brand.name').sort());
    expect(items.find((r) => r['key'] === 'home.title')).toMatchObject({ language: 'gn', words: 4, spans: [{ severity: 'major', category: 'accuracy' }] });

    const plants = records.filter((r) => r['type'] === 'plant');
    expect(plants).toHaveLength(3);
    for (const plant of plants) {
      const item = POOL.find((p) => p.id === plant['id']);
      expect(plant).toMatchObject({ language: 'gn', kind: item?.kind, caught: true, caughtByCorrection: true });
      expect(plant['characters']).toBe(chars(plant['translation'] as string));
    }
  });

  it('adds to the report of a run resumed under the same go-ahead id, and starts afresh for another id', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-report-'));
    dirs.push(dir);
    const file = path.join(dir, 'quality.jsonl');
    const lines = (): unknown[] => readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as unknown);
    qualityReport(file, 'run-a').write({ type: 'call', language: 'ar' });
    qualityReport(file, 'run-a').write({ type: 'call', language: 'fr' });
    expect(lines()).toEqual([{ type: 'go-ahead', id: 'run-a' }, { type: 'call', language: 'ar' }, { type: 'call', language: 'fr' }]);
    qualityReport(file, 'run-b').write({ type: 'call', language: 'hi' });
    expect(lines()).toEqual([{ type: 'go-ahead', id: 'run-b' }, { type: 'call', language: 'hi' }]);
    qualityReport(file).write({ type: 'call', language: 'ja' });
    expect(lines()).toEqual([{ type: 'call', language: 'ja' }]);
  });
});
