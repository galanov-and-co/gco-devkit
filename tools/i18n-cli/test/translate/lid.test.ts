import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { readLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient } from '../../src/translate/client.js';
import type { TranslateRequest } from '../../src/translate/client.js';
import { acceptedLabels, acceptedOf, correctiveNote, labelled, PASSAGE, passages } from '../../src/translate/lid/index.js';
import { downloadCommand, lidProblems, MODEL, MODEL_ENV, modelPath } from '../../src/translate/lid/model.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, runSync } from '../helpers.js';
import { CELLS, fakeLid, KEEP } from './prompts.js';

const lockOf = (root: string) => readLock(path.join(root, LOCK_FILE));
const summary = (requests: readonly { kind: string; language: string; items: readonly { key: string }[] }[]) =>
  requests.map((r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`);

function synced(fixture: string): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

describe('language-ID: passages', () => {
  it('pools values in order into passages of at least 60 code points; a short remainder joins the last', () => {
    const values = ['a'.repeat(30), 'b'.repeat(29), 'c'.repeat(10), 'd'.repeat(70), 'e'.repeat(5)].map((text, i) => ({ key: `k${i}`, text }));
    expect(passages(values).map((p) => p.keys)).toEqual([['k0', 'k1'], ['k2', 'k3', 'k4']]);
    for (const passage of passages(values)) expect([...passage.text].length).toBeGreaterThanOrEqual(PASSAGE);
  });

  it('counts code points, collapses whitespace and skips empty values', () => {
    expect(passages([{ key: 'a', text: 'ñ'.repeat(59) }])).toEqual([]);
    expect(passages([{ key: 'a', text: '  x \n y  ' }, { key: 'b', text: ' ' }, { key: 'c', text: 'z'.repeat(60) }])).toEqual([
      { keys: ['a', 'c'], text: `x y ${'z'.repeat(60)}` },
    ]);
  });

  it('under 60 code points in all makes no passage', () => {
    expect(passages([{ key: 'a', text: 'Hola' }, { key: 'b', text: 'mundo' }])).toEqual([]);
  });

  it("labels Tiers 2–3 with lid on; accepted labels are the registry's (the seed alone when it lists none)", () => {
    expect([labelled('gn'), labelled('ace'), labelled('uz'), labelled('fr'), labelled('xx'), labelled('bo')]).toEqual([true, true, false, false, false, false]);
    expect(acceptedLabels('gn')).toEqual(['gug_Latn']);
    expect(acceptedLabels('kmr')).toEqual(['kmr_Latn', 'kiu_Latn']);
    expect(acceptedLabels('xx')).toEqual([]);
    expect(acceptedOf({ glotlid: 'gug_Latn' })).toEqual(['gug_Latn']);
    expect(acceptedOf({ glotlid: 'kmr_Latn', glotlidAccepted: ['kmr_Latn', 'kiu_Latn'] })).toEqual(['kmr_Latn', 'kiu_Latn']);
    expect(correctiveNote('gn', 'grn_Latn')).toMatch(/read this text as grn_Latn, not gug_Latn: write it in .+ \(gn\)/);
  });
});

describe('language-ID: the run', () => {
  it('a Tier 3 language whose passages carry the accepted label is written with no retry', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const lid = fakeLid('gn');
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    expect(lid.texts.length).toBeGreaterThan(0);
    expect(summary(client.requests).map((s) => s.split(' ')[0])).toEqual(['translate', 'review']);
    expect(result.languages['gn']?.lid).toEqual([]);
    expect(Object.values(lockOf(root).entries['gn'] ?? {}).some((e) => e['lid'] !== undefined)).toBe(false);
  });

  it('a mislabelled passage has its keys translated and reviewed once more with the corrective note; relabelled accepted, they pass', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const lid = fakeLid('gn', (_text, call) => (call === 1 ? 'grn_Latn' : undefined));
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    const retry = client.requests[2] as TranslateRequest;
    expect(summary(client.requests).map((s) => s.split(' ')[0])).toEqual(['translate', 'review', 'translate', 'review']);
    expect(retry.items.length).toBeGreaterThan(0);
    for (const item of retry.items) expect(item.note).toBe(correctiveNote('gn', 'grn_Latn'));
    expect(retry.prompt).toContain(correctiveNote('gn', 'grn_Latn'));
    expect(result.languages['gn']?.lid).toEqual([]);
  });

  it('a passage still mislabelled after the retry marks its keys lid failed in the lock and the result', async () => {
    const root = synced('tier3');
    const lid = fakeLid('gn', () => 'grn_Latn');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['gn'], lid });
    const retried = (client.requests[2] as TranslateRequest).items.map((i) => i.key);
    expect(result.languages['gn']?.lid.map((o) => o.key)).toEqual(retried);
    for (const outcome of result.languages['gn']?.lid ?? []) expect(outcome.reason).toBe('language-ID read grn_Latn');
    const entries = lockOf(root).entries['gn'] ?? {};
    for (const key of retried) expect(entries[key]).toMatchObject({ kind: 'model', lid: 'failed' });
  });

  it('refuses before any call when a Tier 2–3 language needs translating and no identifier is given', async () => {
    const root = synced('tier3');
    const client = fakeClient({ keep: KEEP });
    const result = await translate(root, { client, cells: CELLS, only: ['gn'] });
    expect(client.requests).toEqual([]);
    expect(result.problems.map((p) => `${p.file}: ${p.problem}`)).toEqual([
      'i18n/gn.json: a Tier 2–3 language is checked by language-ID, and no language identifier was given.',
    ]);
  });

  it('never labels Tier 0 or Tier 1 languages', async () => {
    const root = synced('tier3');
    const lid = fakeLid('uz', () => 'none');
    await translate(root, { client: fakeClient({ keep: KEEP }), cells: CELLS, only: ['uz'], lid });
    const web = synced('web-only');
    await translate(web, { client: fakeClient({ keep: KEEP }), cells: CELLS, lid });
    expect(lid.texts).toEqual([]);
  });
});

describe('language-ID: the model', () => {
  const scratch = (): string => path.dirname(copyFixture('web-only'));

  it('a missing model is refused, naming the download command and its SHA-256', () => {
    const model = path.join(scratch(), 'glotlid', 'model_v3.bin');
    const [problem, ...rest] = lidProblems({ model, uv: true }, ['gn']);
    expect(rest).toEqual([]);
    expect(problem?.problem).toBe('the GlotLID model is missing; language-ID of gn (Tiers 2–3) needs it.');
    expect(problem?.fix).toContain(downloadCommand(model));
    expect(problem?.fix).toContain(MODEL.sha256);
    expect(downloadCommand(model)).toBe(`curl -L --fail --create-dirs -o '${model}' '${MODEL.url}' && shasum -a 256 '${model}'`);
  });

  it('a model of the wrong size and a missing uv are refused; nothing is needed when no language is labelled', () => {
    const dir = scratch();
    mkdirSync(dir, { recursive: true });
    const model = path.join(dir, 'model_v3.bin');
    writeFileSync(model, 'partial');
    expect(lidProblems({ model, uv: false }, ['gn', 'ace']).map((p) => p.problem)).toEqual([
      `the GlotLID model is 7 bytes, not ${MODEL.bytes}; language-ID of gn, ace (Tiers 2–3) needs it.`,
      'uv is not installed; language-ID of gn, ace (Tiers 2–3) runs the model with it.',
    ]);
    expect(lidProblems({ model, uv: false }, [])).toEqual([]);
  });

  it('reads the model from the environment variable, else the user cache directory', () => {
    expect(modelPath({ [MODEL_ENV]: '/m/model.bin' })).toBe('/m/model.bin');
    expect(modelPath({ XDG_CACHE_HOME: '/c' })).toBe('/c/gco-i18n/glotlid/model_v3.bin');
    expect(modelPath({})).toMatch(/gco-i18n\/glotlid\/model_v3\.bin$/);
  });
});
