/**
 * The drill's runner pieces (phase-12-drill.md steps 2–4): native text's sentence split and editions, the accepted
 * labels' cover, the drill product's spec, the runner's cumulative caps, and arm 2 with its control and its
 * qualification effect, every model call answered by a scripted client and spent through the budget module.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';
import { EXCLUDED, getLanguage, LANGUAGES } from '@galanov-and-co/i18n/registry';
import { describe, expect, it } from 'vitest';

import { emptyLock, parseLock, readLock, writeLock } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { SpendStop } from '../../src/translate/budget.js';
import { fakeClient } from '../../src/translate/client.js';
import type { Cell, ModelClient, Reply } from '../../src/translate/client.js';
import { translate } from '../../src/translate/run.js';
import { loadPool } from '../../drill/plant-pool.js';
import {
  armItems,
  BACK_TRANSLATION_NOTE,
  backTranslationPrompt,
  parseBackTranslation,
  reportedPlants,
  retriedOn,
  retryFlagged,
  runArms,
  runEffect,
  runLanguages,
  seeded,
  sentenceKeys,
  Spender,
  wilsonLower,
} from '../../drill/arms.js';
import type { ArmsRecord } from '../../drill/arms.js';
import { arm3Items, cutoffOf, flags } from '../../drill/arm3.js';
import { fits } from '../../drill/metricx.js';
import {
  ACCEPTED_COVER,
  decide,
  driftLabels,
  inScript,
  itselfLabels,
  ITSELF,
  RULED_ITSELF,
  shares,
} from '../../drill/labels.js';
import { editionOf, EDITIONS, sentencesOf } from '../../drill/native-text.js';
import { drillSpec } from '../../drill/product.js';
import { finish, remaining, routingCheck, selfReviews, spentIn } from '../../drill/run.js';
import { PLANTS, readSample, SENTENCE_WORDS } from '../../drill/sizes.js';
import { wordsOf } from '../../drill/spans.js';
import { copyFixture, readJson, runSync, writeJson } from '../helpers.js';
import { CELLS, FABLE, KEEP, OPUS } from '../translate/prompts.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

const scratch = (): string => mkdtempSync(path.join(tmpdir(), 'gco-i18n-drill-'));
const en = readSample();
const pool = loadPool(PLANTS);
const cell = (row: string, provider: 'claude' | 'codex'): Cell => ({
  row,
  provider,
  model: `${provider}-model`,
  effort: 'high',
});

describe('native text', () => {
  it('splits on each script’s sentence marks and keeps 30–300 code points', () => {
    const text =
      'Short. This sentence is long enough to be kept as one. ' +
      'ሰላም ነው። '.repeat(1) +
      'ይህ ዓረፍተ ነገር በቂ ርዝመት ያለው ነው፣ ስለዚህ ይቀመጣል። ' +
      'ဤစာကြောင်းသည် လုံလောက်သော အရှည်ရှိသည်၊ ထို့ကြောင့် သိမ်းထားသည်။';
    expect(sentencesOf(text)).toEqual([
      'This sentence is long enough to be kept as one.',
      'ይህ ዓረፍተ ነገር በቂ ርዝመት ያለው ነው፣ ስለዚህ ይቀመጣል።',
      'ဤစာကြောင်းသည် လုံလောက်သော အရှည်ရှိသည်၊ ထို့ကြောင့် သိမ်းထားသည်။',
    ]);
  });

  it('cuts a piece longer than 300 code points at spaces', () => {
    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const out = sentencesOf(words);
    expect(out.length).toBeGreaterThan(1);
    expect(out.every((s) => [...s].length <= 300 && [...s].length >= 30)).toBe(true);
    expect(out.join(' ')).toBe(words);
  });

  it('maps every registry language to an edition, and kl to none', () => {
    // The drill's table keeps the languages it read, PD-133's exclusions (kl, nhe) among them.
    const drilled = new Set([...LANGUAGES, ...EXCLUDED].map((l) => l.code));
    for (const code of Object.keys(EDITIONS)) expect(drilled.has(code), code).toBe(true);
    expect(editionOf('fr')).toEqual({ edition: 'fr' });
    expect(editionOf('sr-Latn')).toEqual({ edition: 'sr', variant: 'sr-el' });
    expect(editionOf('hmn')).toEqual({ edition: 'mww', incubator: true });
    expect(editionOf('kl')).toBeNull();
  });
});

describe('accepted labels', () => {
  it('takes the most frequent labels until they cover 90%', () => {
    expect(ACCEPTED_COVER).toBe(0.9);
    expect(shares([...Array(9).fill('a'), 'b']).accepted).toEqual(['a']);
    expect(shares([...Array(8).fill('a'), 'b', 'c']).accepted).toEqual(['a', 'b']);
    expect(shares(['b', 'a', 'a', 'b', 'c']).shares.map((s) => s.label)).toEqual(['a', 'b', 'c']);
  });

  it('keeps a sentence when at least half its letters are in the registry script, Han for Hans', () => {
    expect([
      inScript('Привет мир', 'Cyrl'),
      inScript('Привет world wide', 'Cyrl'),
      inScript('1999', 'Latn'),
      inScript('中文字 ab', 'Hans'),
    ]).toEqual([true, false, false, true]);
  });

  it('reads itself as the seed or a macrolanguage member in its script that seeds no other language, and drift as another Tier 0–1 seed', () => {
    expect([...itselfLabels('ar', { ar: { members: ['arb', 'arz', 'ary'] } })].sort()).toEqual([
      'arb_Arab',
      'ary_Arab',
      'arz_Arab',
    ]);
    const itself = itselfLabels('ms', { ms: { members: ['zsm', 'ind'] } });
    expect([...itself]).toEqual(['zsm_Latn']);
    const drift = driftLabels(itself);
    expect([drift.has('ind_Latn'), drift.has('eng_Latn'), drift.has('gug_Latn')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('counts the labels PD-133 ruled are tet and zgh as themselves', () => {
    expect([...itselfLabels('tet', {})].sort()).toEqual(['tdt_Latn', 'tet_Latn']);
    expect([...itselfLabels('zgh', {})].sort()).toEqual(['tzm_Tfng', 'zgh_Tfng']);
    // The registry took the re-derived decision: language-ID on, every ruled label accepted.
    for (const [code, labels] of Object.entries(RULED_ITSELF)) {
      const language = getLanguage(code);
      expect([language?.lid, labels.every((l) => language?.glotlidAccepted?.includes(l))]).toEqual([
        'on',
        true,
      ]);
    }
  });

  it(`turns lid off under ${ITSELF * 100}% itself or when a drift language leads, and drops drift labels from the accepted set`, () => {
    const drift = new Set(['eng_Latn']);
    const own = new Set(['ton_Latn']);
    const kept = decide([...Array(88).fill('ton_Latn'), ...Array(12).fill('eng_Latn')], own, drift);
    expect([kept.lid, kept.covering, kept.accepted, kept.removed, kept.acceptedCover]).toEqual([
      'on',
      ['ton_Latn', 'eng_Latn'],
      ['ton_Latn'],
      ['eng_Latn'],
      0.88,
    ]);
    const low = decide([...Array(79).fill('ton_Latn'), ...Array(21).fill('smo_Latn')], own, drift);
    expect([low.lid, low.accepted]).toEqual(['off', ['ton_Latn', 'smo_Latn']]);
    expect(
      decide([...Array(51).fill('eng_Latn'), ...Array(49).fill('ton_Latn')], own, drift).why,
    ).toMatch(/under 80%/);
    const split = new Set(['a_Latn', 'b_Latn', 'c_Latn', 'd_Latn', 'e_Latn']);
    const led = decide(
      [...[...split].flatMap((l) => Array(16).fill(l) as string[]), ...Array(20).fill('eng_Latn')],
      split,
      drift,
    );
    expect([led.itselfShare, led.top, led.lid, led.why]).toEqual([
      0.8,
      'eng_Latn',
      'off',
      'labelled mostly as eng_Latn, a drift language',
    ]);
  });
});

describe('the drill product', () => {
  it('omits every registry language but English and the ones named', () => {
    const spec = drillSpec(['fr', 'gn']) as { i18n: { maxTier: number; omit: string[] } };
    expect(spec.i18n.maxTier).toBe(3);
    expect(spec.i18n.omit).toHaveLength(LANGUAGES.length - 3);
    expect(spec.i18n.omit).not.toContain('gn');
    expect(() => drillSpec(['xx'])).toThrow(/not registry languages: xx/);
  });
});

describe('the runner’s caps', () => {
  it('passes what is left of the go-ahead after the other locks’ ledgers', () => {
    const dir = scratch();
    const lock = emptyLock();
    lock.ledger['g1'] = { calls: 5, outputTokens: 900, log: [] };
    writeLock(path.join(dir, 'a.lock'), lock);
    expect(spentIn(path.join(dir, 'a.lock'), 'g1')).toEqual({ calls: 5, outputTokens: 900 });
    expect(spentIn(path.join(dir, 'a.lock'), 'other')).toEqual({ calls: 0, outputTokens: 0 });
    expect(spentIn(path.join(dir, 'missing.lock'), 'g1')).toEqual({ calls: 0, outputTokens: 0 });
    expect(
      remaining({ calls: 78, outputTokens: 245_000 }, [
        { calls: 5, outputTokens: 900 },
        { calls: 3, outputTokens: 100 },
      ]),
    ).toEqual({ calls: 70, outputTokens: 244_000 });
  });
});

describe('the runner under a cap below the pilot’s calls', () => {
  /** The calls the pilot's default row made through this runner (results.md Phase 12 step 4). */
  const PILOT_CALLS = 16;
  const CAP = PILOT_CALLS - 1;
  const TOKENS = 1_000_000;

  /** `drill/run.ts` on `root` under `CAP`, its CLI `translate` with the fake client: the exit code, the events and the CLI's stderr. */
  function capped(root: string): {
    status: number | null;
    events: Record<string, unknown>[];
    stderr: string;
  } {
    const dir = scratch();
    const cli = path.join(dir, 'cli.mjs');
    const standIn = fileURLToPath(new URL('./fake-translate-cli.ts', import.meta.url));
    const cwd = fileURLToPath(new URL('../..', import.meta.url));
    writeFileSync(
      cli,
      `import { spawnSync } from 'node:child_process';\nconst run = spawnSync(process.execPath, ['--import', 'tsx', ${JSON.stringify(standIn)}, ...process.argv.slice(2)], { cwd: ${JSON.stringify(cwd)}, stdio: 'inherit' });\nprocess.exit(run.status ?? 1);\n`,
    );
    const events = path.join(dir, 'run.events.json');
    const caps = `${String(CAP)},${String(TOKENS)}`;
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('../../drill/run.ts', import.meta.url)),
        '--root',
        root,
        '--cli',
        cli,
        '--go-ahead',
        'g',
        '--caps',
        caps,
        '--marker',
        caps,
        '--events',
        events,
      ],
      { encoding: 'utf8' },
    );
    return {
      status: run.status,
      events: JSON.parse(readFileSync(events, 'utf8')) as Record<string, unknown>[],
      stderr: readFileSync(path.join(dir, 'run.stderr.txt'), 'utf8'),
    };
  }

  it('aborts before the call past the cap and logs it, on the fake client; a resume under the same id makes no call', () => {
    // Every Tier 0 language of web-only: a translate and a review call each, more than the cap.
    const root = copyFixture('web-only');
    const spec = readJson<{ i18n: { omit: string[] } }>(root, '.gco.spec.json');
    writeJson(root, '.gco.spec.json', { ...spec, i18n: { ...spec.i18n, omit: [] } });
    runSync(root);
    expect(2 * LANGUAGES.filter((l) => l.tier === 0 && l.code !== 'en').length).toBeGreaterThan(
      CAP,
    );

    const first = capped(root);
    expect(first.status).toBe(1);
    expect(first.events[0]).toMatchObject({
      event: 'start',
      left: { calls: CAP, outputTokens: TOKENS },
    });
    expect(first.events.find((e) => e['event'] === 'exit')).toMatchObject({
      code: 1,
      inThisLock: { calls: CAP },
    });
    expect(first.stderr).toContain(
      `gco-i18n: stopped: go-ahead g is spent: ${String(CAP)} of ${String(CAP)} calls`,
    );
    expect(first.stderr).toContain(`fake client: ${String(CAP)} requests\n`);
    const ledger = readLock(path.join(root, LOCK_FILE)).ledger['g'];
    expect([ledger?.calls, (ledger?.['log'] as unknown[]).length]).toEqual([CAP, CAP]);
    expect(ledger?.['aborted']).toMatch(/^go-ahead g is spent/);

    const again = capped(root);
    expect(again.status).toBe(1);
    expect(again.events[0]).toMatchObject({
      event: 'start',
      inThisLock: { calls: CAP },
      left: { calls: CAP },
    });
    expect(again.stderr).toContain('fake client: 0 requests\n');
    expect(readLock(path.join(root, LOCK_FILE)).ledger['g']?.calls).toBe(CAP);
  });
});

/** A scripted client: back-translations echo, reviews correct the keys `flag` names. */
function scripted(
  flag: (prompt: string, key: string) => boolean,
): ModelClient & { prompts: string[] } {
  const prompts: string[] = [];
  const keysOf = (prompt: string): string[] =>
    [...prompt.matchAll(/"key": "([^"]+)"/g)].map((m) => m[1] as string);
  const reply = (text: string): Reply => ({ text, inputTokens: 100, outputTokens: 50 });
  return {
    prompts,
    loggedIn: () => Promise.resolve(['claude', 'codex']),
    translate: async (request) => {
      prompts.push(request.prompt);
      const keys = [...new Set(keysOf(request.prompt))];
      if (request.prompt.includes('into English'))
        return reply(
          JSON.stringify({ items: keys.map((key) => ({ key, english: `back ${key}` })) }),
        );
      return reply(
        JSON.stringify({
          verdict: { value: 'usable' },
          items: keys.map((key) => ({ key, message: `retried ${key}` })),
        }),
      );
    },
    review: async (request) => {
      prompts.push(request.prompt);
      const keys = [...new Set(keysOf(request.prompt.slice(request.prompt.indexOf('# Review'))))];
      return reply(
        JSON.stringify({
          verdict: { value: 'usable' },
          items: keys.map((key) =>
            flag(request.prompt, key)
              ? { key, result: 'corrected', message: 'x', reason: `wrong ${key}` }
              : { key, result: 'pass' },
          ),
        }),
      );
    },
  };
}

const catalog = (): TranslationCatalog =>
  Object.fromEntries(Object.keys(en).map((key) => [key, `gn ${key}`]));
const plantsReport = pool
  .map((p, i) =>
    JSON.stringify({
      type: 'plant',
      language: 'gn',
      key: `x.${i}`,
      id: p.id,
      translation: `plant ${p.id}`,
    }),
  )
  .join('\n');

describe("the runner's routing check", () => {
  const both = `${DEFAULT_ROW}: claude opus translates, codex gpt-6.1-sol reviews; retry ${RETRY_ROW}: claude fable translates, codex gpt-6-astra reviews`;
  const claude = `${DEFAULT_ROW}: claude opus translates, claude fable reviews; retry ${RETRY_ROW}: claude fable translates, claude opus reviews`;
  const self = `${DEFAULT_ROW}: claude opus translates, claude opus reviews; retry ${RETRY_ROW}: claude fable translates, claude opus reviews`;
  it('needs another provider on every row by default (PD-95, PD-96)', () => {
    expect(routingCheck(both, false)).toMatchObject({
      pairs: [
        ['claude', 'codex'],
        ['claude', 'codex'],
      ],
      crossProvider: true,
      ok: true,
    });
    expect(routingCheck(claude, false)).toMatchObject({
      crossProvider: false,
      crossModel: true,
      ok: false,
    });
  });
  it('under --cross-model, another model on every row (PD-129)', () => {
    expect(routingCheck(claude, true).ok).toBe(true);
    expect(routingCheck(self, true)).toMatchObject({ crossModel: false, ok: false });
    expect(routingCheck('no routing here', true).ok).toBe(false);
  });

  /** A synced fixture's lock after a fake-client run on `cells`. */
  async function lockAfter(cells: {
    translator: Cell;
    reviewer: Cell;
    singleProvider?: boolean;
  }): Promise<ReturnType<typeof readLock>> {
    const root = copyFixture('web-only');
    runSync(root);
    await translate(root, { client: fakeClient({ keep: KEEP }), cells, only: ['fr'] });
    return readLock(path.join(root, LOCK_FILE));
  }

  it("reads back from the lock each entry whose review ran on its translator's cell", async () => {
    expect(selfReviews(await lockAfter(CELLS), false)).toEqual([]);
    const crossModel = await lockAfter({ translator: OPUS, reviewer: FABLE, singleProvider: true });
    expect(selfReviews(crossModel, true)).toEqual([]);
    expect(selfReviews(crossModel, false).length).toBeGreaterThan(0);
    // A mutant routing: the translating model reviews.
    const mutant = await lockAfter({ translator: OPUS, reviewer: OPUS, singleProvider: true });
    const self = selfReviews(mutant, true);
    expect(self.length).toBe(
      Object.values(mutant.entries['fr'] ?? {}).filter((e) => e.review !== undefined).length,
    );
    expect(self.length).toBeGreaterThan(0);
    expect(self.every((s) => s.startsWith('fr '))).toBe(true);
  });

  /** The runner run end to end on `root` with a stand-in CLI that prints `line` and exits `code`: its exit code and events. */
  function runner(
    root: string,
    line: string,
    code: number,
  ): { status: number | null; events: { event: string }[] } {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-runner-'));
    const cli = path.join(dir, 'cli.mjs');
    writeFileSync(
      cli,
      `process.stdout.write(${JSON.stringify(`${line}\n`)}); setTimeout(() => process.exit(${String(code)}), 50);\n`,
    );
    const events = path.join(dir, 'run.events.json');
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        fileURLToPath(new URL('../../drill/run.ts', import.meta.url)),
        '--root',
        root,
        '--cli',
        cli,
        '--go-ahead',
        'g',
        '--caps',
        '10,1000',
        '--marker',
        '8,800',
        '--events',
        events,
        '--cross-model',
      ],
      { encoding: 'utf8' },
    );
    return {
      status: run.status,
      events: JSON.parse(readFileSync(events, 'utf8')) as { event: string }[],
    };
  }

  it("exits 1 on a self-review the lock shows, and with the run's own code when that is not 0", async () => {
    const claude = `${DEFAULT_ROW}: claude opus translates, claude fable reviews`;
    const clean = copyFixture('web-only');
    writeLock(
      path.join(clean, LOCK_FILE),
      await lockAfter({ translator: OPUS, reviewer: FABLE, singleProvider: true }),
    );
    expect(runner(clean, claude, 0).status).toBe(0);
    expect(runner(clean, claude, 2).status).toBe(2);
    const selfReviewed = copyFixture('web-only');
    writeLock(
      path.join(selfReviewed, LOCK_FILE),
      await lockAfter({ translator: OPUS, reviewer: OPUS, singleProvider: true }),
    );
    const run = runner(selfReviewed, claude, 0);
    expect(run.status).toBe(1);
    expect(run.events.map((e) => e.event)).toContain('self-reviews');
    expect(finish(path.join(selfReviewed, LOCK_FILE), null, true).exitCode).toBe(1);
    expect(finish(path.join(clean, 'none.lock'), null, true)).toEqual({ exitCode: 1, self: [] });
  });
});

describe('arm 2 and the control', () => {
  it('draws 20 plants and 20 length-matched decoys, shuffled under neutral keys, the same for one seed', () => {
    const plants = reportedPlants(
      `${JSON.stringify({ type: 'go-ahead', id: 'g' })}\n${plantsReport}\n`,
      'gn',
    );
    expect(plants).toHaveLength(20);
    const items = armItems({ en, catalog: catalog(), pool, plants, random: seeded(7) });
    expect(items).toHaveLength(40);
    expect(items.filter((i) => i.source === 'plant')).toHaveLength(20);
    const decoys = items.filter((i) => i.source === 'decoy');
    expect(new Set(decoys.map((d) => d.id)).size).toBe(20);
    expect(decoys.every((d) => sentenceKeys(en).includes(d.id))).toBe(true);
    expect(items.map((i) => i.key)).toEqual(
      Array.from({ length: 40 }, (_, i) => `item.${String(i + 1).padStart(2, '0')}`),
    );
    expect(armItems({ en, catalog: catalog(), pool, plants, random: seeded(7) })).toEqual(items);
    expect(items.find((i) => i.source === 'plant')?.english).toBe(
      pool.find((p) => p.id === items.find((i) => i.source === 'plant')?.id)?.original,
    );
  });

  it('leaves out a plant the translator dropped, and its decoy', () => {
    const plants = reportedPlants(plantsReport, 'gn').map((p, i) =>
      i === 0 ? { ...p, translation: null } : p,
    );
    expect(armItems({ en, catalog: catalog(), pool, plants, random: seeded(1) })).toHaveLength(38);
  });

  it('back-translates, reviews with the back-translation and reviews plainly: three calls on the ledger', async () => {
    const dir = scratch();
    const plants = reportedPlants(plantsReport, 'gn');
    const items = armItems({ en, catalog: catalog(), pool, plants, random: seeded(3) });
    const flagged = items[0]?.key as string;
    const client = scripted(
      (prompt, key) => key === flagged && prompt.includes(BACK_TRANSLATION_NOTE),
    );
    const spender = new Spender(
      path.join(dir, 'arms.lock'),
      { goAhead: 'g', maxCalls: 10, maxOutputTokens: 100_000 },
      client,
    );
    const outcomes = await runArms(spender, 'gn', cell(DEFAULT_ROW, 'codex'), 'brief', items);
    expect(client.prompts[0]).toContain('into English');
    expect(client.prompts[1]).toContain(`"backTranslation": "back ${items[1]?.key as string}"`);
    expect(client.prompts[2]).not.toContain('backTranslation');
    expect(outcomes.find((o) => o.key === flagged)).toMatchObject({
      arm2: 'corrected',
      control: 'pass',
      arm2Reason: `wrong ${flagged}`,
    });
    expect(outcomes.filter((o) => o.arm2 === 'corrected')).toHaveLength(1);
    const ledger = parseLock(readFileSync(path.join(dir, 'arms.lock'), 'utf8'), 'arms.lock').ledger[
      'g'
    ] as { calls: number; outputTokens: number; log: { kind: string; estimated?: true }[] };
    expect(ledger.calls).toBe(3);
    expect(ledger.outputTokens).toBe(150);
    expect(ledger.log.map((r) => r.kind)).toEqual(['back-translation', 'review', 'review']);
    expect(ledger.log.every((r) => r.estimated === undefined)).toBe(true);
    expect(spender.calls.map((c) => c.role)).toEqual([
      'arm2-back-translation',
      'arm2-review',
      'control-review',
    ]);
  });

  it('stops before a call past the cap', async () => {
    const dir = scratch();
    const items = armItems({
      en,
      catalog: catalog(),
      pool,
      plants: reportedPlants(plantsReport, 'gn'),
      random: seeded(3),
    });
    const spender = new Spender(
      path.join(dir, 'arms.lock'),
      { goAhead: 'g', maxCalls: 2, maxOutputTokens: 100_000 },
      scripted(() => false),
    );
    await expect(
      runArms(spender, 'gn', cell(DEFAULT_ROW, 'codex'), 'brief', items),
    ).rejects.toThrow(SpendStop);
    expect(spender.calls).toHaveLength(2);
  });
});

describe('arm 3', () => {
  it('scores the sentence-length units with a translation, then the plants against their original English', () => {
    const items = arm3Items('gn', en, catalog(), pool, plantsReport);
    expect(items.filter((i) => i.source === 'unit').map((i) => i.id)).toEqual(sentenceKeys(en));
    const plants = items.filter((i) => i.source === 'plant');
    expect(plants).toHaveLength(20);
    expect(plants[0]).toEqual({
      language: 'gn',
      source: 'plant',
      id: pool[0]?.id,
      english: pool[0]?.original,
      translation: `plant ${pool[0]?.id}`,
    });
  });

  it("flags a score above the real units' 90th percentile, MetricX's worse end", () => {
    const scores = Array.from({ length: 11 }, (_, i) => i);
    expect(cutoffOf(scores)).toBe(9);
    expect(cutoffOf([1, 2])).toBeCloseTo(1.9);
    expect([flags(9, 9), flags(9.01, 9)]).toEqual([false, true]);
    expect(() => cutoffOf([])).toThrow(/no real unit/);
  });

  it('does not attempt a MetricX variant whose weights exceed physical memory', () => {
    const gib24 = 24 * 2 ** 30;
    expect([fits('xxl', gib24), fits('xl', gib24), fits('large', gib24)]).toEqual([
      false,
      true,
      true,
    ]);
  });
});

describe('arm 2’s qualification effect', () => {
  it('retries each flag once on the retry row and judges the retried text again; an earlier retry takes none', async () => {
    const dir = scratch();
    const keys = sentenceKeys(en);
    const [a, b, c] = keys as [string, string, string];
    // Judged first: a, b and c flagged; after the retry only b still is.
    const client = scripted((prompt, key) =>
      prompt.includes('retried ')
        ? key === b
        : [a, b, c].includes(key) && prompt.includes(BACK_TRANSLATION_NOTE),
    );
    const spender = new Spender(
      path.join(dir, 'arms.lock'),
      { goAhead: 'g', maxCalls: 10, maxOutputTokens: 100_000 },
      client,
    );
    const units = await runEffect(
      spender,
      'gn',
      {
        judge: cell(DEFAULT_ROW, 'codex'),
        translator: cell(RETRY_ROW, 'claude'),
        reviewer: cell(RETRY_ROW, 'codex'),
      },
      { en, product: 'brief', catalog: catalog(), retriedKeys: new Set([c]) },
    );
    expect(units).toHaveLength(keys.length);
    expect(units.find((u) => u.key === a)).toMatchObject({
      flagged: true,
      stillFlagged: false,
      retried: { translation: `retried ${a}` },
    });
    expect(units.find((u) => u.key === b)).toMatchObject({ flagged: true, stillFlagged: true });
    expect(units.find((u) => u.key === c)).toMatchObject({
      flagged: true,
      alreadyRetried: true,
      stillFlagged: true,
    });
    expect(units.filter((u) => u.flagged)).toHaveLength(3);
    expect(spender.calls.map((call) => `${call.role}:${call.row}`)).toEqual([
      `effect-back-translation:${DEFAULT_ROW}`,
      `effect-review:${DEFAULT_ROW}`,
      `effect-retry-translate:${RETRY_ROW}`,
      `effect-retry-review:${RETRY_ROW}`,
      `effect-rejudge-back-translation:${DEFAULT_ROW}`,
      `effect-rejudge-review:${DEFAULT_ROW}`,
    ]);
  });

  it('reads the units the drill retried from the lock', () => {
    const lock = emptyLock();
    lock.entries['gn'] = {
      'a.x': {
        source: 's',
        value: 'v',
        kind: 'model',
        translator: { row: RETRY_ROW, provider: 'claude', model: 'm' },
      },
      'a.y': {
        source: 's',
        value: 'v',
        kind: 'model',
        translator: { row: DEFAULT_ROW, provider: 'claude', model: 'm' },
      },
    };
    expect([...retriedOn(lock, 'gn', RETRY_ROW)]).toEqual(['a.x']);
  });

  it('bounds a still-flagged share by Wilson: 7 of 33 reaches 0.10, 6 does not', () => {
    expect(wilsonLower(6, 33)).toBeCloseTo(0.0861, 3);
    expect(wilsonLower(7, 33)).toBeCloseTo(0.1068, 3);
    expect(wilsonLower(0, 0)).toBe(0);
  });

  it('parses back-translations, skipping malformed items', () => {
    expect([
      ...parseBackTranslation(
        '```json\n{"items": [{"key": "a", "english": "x"}, {"key": 1}, "z"]}\n```',
      ),
    ]).toEqual([['a', 'x']]);
    expect(
      backTranslationPrompt('gn', [
        { key: 'item.01', source: 'unit', id: 'k', english: 'E', context: 'c', translation: 'T' },
      ]),
    ).toContain('"text": "T"');
  });
});

describe('sentence-length units', () => {
  const words = (n: number): string =>
    Array.from({ length: n }, (_, i) => `word${String(i)}`).join(' ');
  const unit = (message: string): SourceCatalog[string] => ({ message, context: 'c' });
  /** Units at 9 and at 10 words, by literal words alone, with one argument, and on a plural's `other` branch. */
  const boundary: SourceCatalog = {
    'marketing.nine': unit(`${words(9)}.`),
    'marketing.ten': unit(`${words(10)}.`),
    'marketing.eightAndArgument': unit(`${words(8)} {name}.`),
    'marketing.nineAndArgument': unit(`${words(9)} {name}.`),
    'counts.nineOther': unit(`{count, plural, one {# ${words(9)}} other {# ${words(8)}}}`),
    'counts.tenOther': unit(`{count, plural, one {# ${words(8)}} other {# ${words(9)}}}`),
  };
  const SENTENCES = ['marketing.ten', 'marketing.nineAndArgument', 'counts.tenOther'];
  const translations: TranslationCatalog = Object.fromEntries(
    Object.keys(boundary).map((key) => [key, `gn ${key}`]),
  );

  it('start at 10 words, an ICU argument counted as one word', () => {
    expect(SENTENCE_WORDS).toBe(10);
    expect(Object.values(boundary).map((u) => wordsOf(u.message))).toEqual([9, 10, 9, 10, 9, 10]);
    expect(sentenceKeys(boundary)).toEqual(SENTENCES);
  });

  it('are the only units arm 2 judges, retries and flags, and the only ones arm 3 scores', async () => {
    const client = scripted(() => true);
    const spender = new Spender(
      path.join(scratch(), 'arms.lock'),
      { goAhead: 'g', maxCalls: 10, maxOutputTokens: 100_000 },
      client,
    );
    const cells = {
      judge: cell(DEFAULT_ROW, 'codex'),
      translator: cell(RETRY_ROW, 'claude'),
      reviewer: cell(RETRY_ROW, 'codex'),
    };
    const units = await runEffect(spender, 'gn', cells, {
      en: boundary,
      product: 'brief',
      catalog: translations,
      retriedKeys: new Set(),
    });
    expect(units.map((u) => [u.key, u.flagged])).toEqual(SENTENCES.map((key) => [key, true]));
    expect(spender.calls.map((call) => call.items)).toEqual([3, 3, 3, 3, 3, 3]);
    // What each call asks about follows its last heading of these; a retry's brief above it may show a short unit as a sibling.
    const asked = (prompt: string): string =>
      prompt.slice(
        Math.max(
          ...['# Texts', '# Review', '# Translate'].map((heading) => prompt.lastIndexOf(heading)),
        ),
      );
    const short = Object.keys(boundary).filter((key) => !SENTENCES.includes(key));
    for (const prompt of client.prompts)
      for (const key of short) expect(asked(prompt), key).not.toContain(`"key": "${key}"`);
    for (const prompt of client.prompts) expect(asked(prompt)).toContain('"key": "marketing.ten"');
    expect(arm3Items('gn', boundary, translations, [], '').map((i) => i.id)).toEqual(SENTENCES);
  });

  it('are the only units the retry takes, whatever the flags name', async () => {
    const spender = new Spender(
      path.join(scratch(), 'arms.lock'),
      { goAhead: 'g', maxCalls: 10, maxOutputTokens: 100_000 },
      scripted(() => false),
    );
    const cells = { translator: cell(RETRY_ROW, 'claude'), reviewer: cell(RETRY_ROW, 'codex') };
    const flagged = new Map([
      ['marketing.nine', 'too literal'],
      ['marketing.ten', 'too literal'],
    ]);
    const retried = await retryFlagged(
      spender,
      'gn',
      cells,
      { en: boundary, product: 'brief', catalog: translations, retriedKeys: new Set() },
      flagged,
      'flagged',
    );
    expect([...retried.keys()]).toEqual(['marketing.ten']);
    expect(spender.calls.map((call) => call.items)).toEqual([1, 1]);
  });
});

describe('the arms’ runs', () => {
  const cells = {
    judge: cell(DEFAULT_ROW, 'codex'),
    translator: cell(RETRY_ROW, 'claude'),
    reviewer: cell(RETRY_ROW, 'codex'),
  };
  const report = ['gn', 'gd']
    .flatMap((tag) =>
      pool.map((p, i) =>
        JSON.stringify({
          type: 'plant',
          language: tag,
          key: `x.${i}`,
          id: p.id,
          translation: `plant ${p.id}`,
        }),
      ),
    )
    .join('\n');
  const run = (dir: string, client: ModelClient, maxCalls: number) =>
    runLanguages(
      new Spender(
        path.join(dir, 'arms.lock'),
        { goAhead: 'g', maxCalls, maxOutputTokens: 100_000 },
        client,
      ),
      {
        mode: 'arms',
        tags: ['gn', 'gd'],
        en,
        product: 'brief',
        catalogOf: catalog,
        cells,
        report,
        pool,
        seed: 3,
        out: path.join(dir, 'arms.json'),
      },
    );

  it('under --max-calls 5 abort before the sixth call and log it; a resume under the same id makes no call', async () => {
    const dir = scratch();
    const client = scripted(() => false);
    await expect(run(dir, client, 5)).rejects.toThrow(SpendStop);
    expect(client.prompts).toHaveLength(5);
    const record = JSON.parse(readFileSync(path.join(dir, 'arms.json'), 'utf8')) as ArmsRecord;
    expect(record.aborted).toMatch(/./);
    expect(Object.keys(record.languages)).toEqual(['gn']);
    expect(record.calls).toHaveLength(5);
    const again = scripted(() => false);
    await expect(run(dir, again, 5)).rejects.toThrow(SpendStop);
    expect(again.prompts).toHaveLength(0);
  });

  it('resumes at the next language with the items an unbroken run draws', async () => {
    const whole = scratch();
    await run(
      whole,
      scripted(() => false),
      10,
    );
    const broken = scratch();
    await expect(
      run(
        broken,
        scripted(() => false),
        4,
      ),
    ).rejects.toThrow(SpendStop);
    const client = scripted(() => false);
    const record = await run(broken, client, 10);
    expect(client.prompts).toHaveLength(3);
    expect(record.resumed).toHaveLength(1);
    expect(record.calls).toHaveLength(7);
    const unbroken = JSON.parse(readFileSync(path.join(whole, 'arms.json'), 'utf8')) as ArmsRecord;
    expect(record.languages).toEqual(unbroken.languages);
  });
});
