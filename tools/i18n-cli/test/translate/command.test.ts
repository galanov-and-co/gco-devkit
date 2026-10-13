import { readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { translateCommand, TRANSLATE_USAGE } from '../../src/cli/translate.js';
import type { TranslateDeps } from '../../src/cli/translate.js';
import { readLock, writeLock } from '../../src/lock/format.js';
import type { LanguageRecord } from '../../src/lock/format.js';
import { LOCK_FILE } from '../../src/product.js';
import { fakeClient, fakeTranslation } from '../../src/translate/client.js';
import type { FakeScript, Provider, ReviewItem } from '../../src/translate/client.js';
import type { GitHub } from '../../src/translate/issue.js';
import { lidProblems } from '../../src/translate/lid/model.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, read, readJson, runSync, writeJson } from '../helpers.js';
import { CELLS, fakeLid, KEEP, tier3With } from './prompts.js';
import { DEFAULT_ROW, RETRY_ROW, rowCells } from '../../src/translate/route.js';

const FLAGS = [
  '--go-ahead',
  'owner-2026-09-30.a',
  '--max-calls',
  '20',
  '--max-output-tokens',
  '100000',
];

/** Fake dependencies: a fake client with `script`, the agent's routing table, a fake language identifier and GitHub. */
function deps(
  script: FakeScript & {
    loggedIn?: Provider[];
    label?: boolean;
    refusal?: string;
    harnessRefusal?: (providers: readonly Provider[]) => string | undefined;
  } = {},
) {
  const client = fakeClient({
    keep: KEEP,
    ...script,
    ...(script.loggedIn === undefined ? {} : { providers: script.loggedIn }),
  });
  const out: string[] = [];
  const err: string[] = [];
  const posts: unknown[] = [];
  const boarded: string[] = [];
  const github: GitHub = {
    get: () => Promise.resolve([]),
    post: (_p, body) => (
      posts.push(body),
      Promise.resolve({ html_url: 'https://github.com/x/1', number: 1 })
    ),
    hasLabel: () => Promise.resolve(script.label ?? true),
    board: (issue) => (boarded.push(issue), Promise.resolve()),
  };
  const lids: string[][] = [];
  const injected: TranslateDeps = {
    ready: (providers) =>
      Promise.resolve(
        providers === undefined ? script.refusal : script.harnessRefusal?.(providers),
      ),
    client: () => Promise.resolve(client),
    models: (row) => rowCells(row),
    lid: (languages) => {
      lids.push([...languages]);
      return Promise.resolve(fakeLid(languages[0] as string));
    },
    github: () => github,
    now: () => new Date('2026-09-30T12:00:00Z'),
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
  };
  return { injected, client, out, err, posts, boarded, lids };
}

function synced(fixture = 'web-only'): string {
  const root = copyFixture(fixture);
  runSync(root);
  return root;
}

/** Every file under `root` with its bytes, to show a run wrote nothing. */
const tree = (root: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map(
        (e) =>
          [
            path.relative(root, path.join(e.parentPath, e.name)),
            readFileSync(path.join(e.parentPath, e.name), 'base64'),
          ] as const,
      )
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const disputing = (item: ReviewItem) => ({
  key: item.key,
  result: 'corrected' as const,
  message: item.translation,
  reason: 'a calque',
});

describe('gco-i18n translate', () => {
  it('refuses without a go-ahead id and both caps, or with a malformed one, before any call', async () => {
    for (const argv of [
      [],
      ['--go-ahead', 'a b', '--max-calls', '1', '--max-output-tokens', '1'],
      ['--go-ahead', 'a', '--max-calls', '0', '--max-output-tokens', '1'],
      ['--go-ahead', 'a', '--max-calls', '2'],
    ]) {
      const { injected, client, err } = deps();
      expect(await translateCommand(argv, injected)).toBe(2);
      expect(err.join('')).toBe(TRANSLATE_USAGE);
      expect(client.requests).toEqual([]);
    }
  });

  it("prints how many look-alike letters a language's answers had written as its own", async () => {
    const { injected, out } = deps({
      translate: (item, request) => ({
        message:
          item.key === 'home.greeting'
            ? 'Æгас цу, {name}, дæ бон!'
            : fakeTranslation(item.english, request.language, KEEP),
      }),
    });
    expect(
      await translateCommand([...FLAGS, '--only', 'os', '--root', tier3With('os')], injected),
    ).toBe(0);
    expect(out[1]).toContain(
      "\nos: 5 written, 2 look-alike letters written as the language's own, verdict native\n",
    );
  });

  it('--retry-disputed translates the disputed keys again; a run without it calls nothing', async () => {
    const root = synced();
    // One key disputed, one corrected in round 1 and passed in round 2, the rest passed.
    const first = deps({
      review: (item) => {
        if (item.key === 'home.greeting') return disputing(item);
        if (item.key === 'home.title' && !item.translation.endsWith(' !'))
          return {
            key: item.key,
            result: 'corrected',
            message: `${item.translation} !`,
            reason: 'livelier',
          };
        return { key: item.key, result: 'pass' };
      },
    });
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], first.injected);
    const results = Object.entries(readLock(path.join(root, LOCK_FILE)).entries['fr'] ?? {}).map(
      ([key, entry]) => `${key} ${entry.review?.result ?? entry.kind}`,
    );
    expect(results).toEqual(
      expect.arrayContaining(['home.greeting disputed', 'home.title corrected']),
    );
    expect(results.filter((line) => line.endsWith(' pass')).length).toBeGreaterThan(0);
    const routine = deps();
    expect(
      await translateCommand([...FLAGS, '--only', 'fr', '--root', root], routine.injected),
    ).toBe(0);
    expect(routine.client.requests).toEqual([]);
    const asked = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--retry-disputed', '--root', root],
        asked.injected,
      ),
    ).toBe(0);
    expect(
      asked.client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`),
    ).toEqual(['translate home.greeting', 'review home.greeting']);
    expect(asked.out[1]).toContain(
      '\nfr: 0 written, 1 unchanged, verdict native\n  unchanged, the value is the one the catalog held: home.greeting\n',
    );
  });

  it('--retry-disputed starts the language identifier for a Tier 2–3 language whose only work is its disputed keys', async () => {
    const root = tier3With('os');
    const first = deps({
      review: (item) =>
        item.key === 'home.greeting' ? disputing(item) : { key: item.key, result: 'pass' },
    });
    await translateCommand([...FLAGS, '--only', 'os', '--root', root], first.injected);
    expect(first.lids).toEqual([['os']]);
    const routine = deps();
    expect(
      await translateCommand([...FLAGS, '--only', 'os', '--root', root], routine.injected),
    ).toBe(0);
    expect([routine.lids, routine.client.requests]).toEqual([[], []]);
    const asked = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'os', '--retry-disputed', '--root', root],
        asked.injected,
      ),
    ).toBe(0);
    expect(asked.lids).toEqual([['os']]);
    expect(
      asked.client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`),
    ).toEqual(['translate home.greeting', 'review home.greeting']);
  });

  it('--retry-disputed names the language it leaves alone for its "cannot" verdict, and what to do', async () => {
    const root = synced();
    const first = deps({
      review: (item) =>
        item.key === 'home.greeting' ? disputing(item) : { key: item.key, result: 'pass' },
      verdict: () => ({ value: 'cannot', reason: 'no written standard' }),
    });
    await translateCommand([...FLAGS, '--only', 'fr,ru', '--root', root], first.injected);
    const line =
      'not retried, verdict "cannot": fr, ru. Omit each in .gco.spec.json, or reword the English each could not translate and run gco-i18n translate --redo fr,ru.\n';
    const asked = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr,ru', '--retry-disputed', '--root', root],
        asked.injected,
      ),
    ).toBe(0);
    expect(asked.client.requests).toEqual([]);
    expect(asked.out[1]).toBe(`i18n translate: 0 calls, 0 output tokens, 0 files written\n${line}`);
    // Only a covered language with a disputed key is named, and only when the run asks for the retry.
    const one = deps();
    await translateCommand(
      [...FLAGS, '--only', 'ru', '--retry-disputed', '--root', root],
      one.injected,
    );
    expect(one.out[1]).toContain(
      'not retried, verdict "cannot": ru. Omit it in .gco.spec.json, or reword the English it could not translate and run gco-i18n translate --redo ru.\n',
    );
    const routine = deps();
    await translateCommand([...FLAGS, '--only', 'fr,ru', '--root', root], routine.injected);
    expect(routine.out.join('')).not.toContain('not retried');
  });

  it('--keys translates the named key again in every model language of the run, with --note in both prompts; a run without it calls nothing', async () => {
    const root = synced();
    await translateCommand([...FLAGS, '--root', root], deps().injected);
    const routine = deps();
    expect(await translateCommand([...FLAGS, '--root', root], routine.injected)).toBe(0);
    expect(routine.client.requests).toEqual([]);
    const asked = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--keys', 'home.title,,home.title', '--note', ' too formal ', '--root', root],
        asked.injected,
      ),
    ).toBe(0);
    expect(
      asked.client.requests.map(
        (r) => `${r.kind} ${r.language} ${r.items.map((i) => i.key).join()}`,
      ),
    ).toEqual([
      'translate fr home.title',
      'review fr home.title',
      'translate ru home.title',
      'review ru home.title',
    ]);
    for (const request of asked.client.requests) {
      expect(request.items[0]?.earlier).toEqual({
        translation: fakeTranslation('Welcome to Nightale', request.language, KEEP),
        remark: 'too formal',
      });
      expect(request.prompt).toContain(': too formal"');
    }
    // The fake answers as it did before, so no catalog changes: the lock alone is written, with the new entries and the ledger.
    const same = '  unchanged, the value is the one the catalog held: home.title\n';
    expect(asked.out[1]).toMatch(/^i18n translate: 4 calls, \d+ output tokens, 1 files written\n/);
    expect(asked.out[1]?.split('\n').slice(1).join('\n')).toBe(
      `fr: 0 written, 1 unchanged\n${same}ru: 0 written, 1 unchanged\n${same}`,
    );
    expect(readLock(path.join(root, LOCK_FILE)).ledger['owner-2026-09-30.a']).toMatchObject({
      calls: 8,
    });
    const after = deps();
    expect(await translateCommand([...FLAGS, '--root', root], after.injected)).toBe(0);
    expect(after.client.requests).toEqual([]);
  });

  it("names the unchanged keys of a language a model writes, and only counts a pseudo-locale's or a transliterated language's", async () => {
    const named =
      'verdict native\n  unchanged, the value is the one the catalog held: home.greeting\n';
    for (const [fixture, only, summary] of [
      [
        'web-only',
        [],
        `fr: 0 written, 1 unchanged, ${named}ru: 0 written, 1 unchanged, ${named}en-XA: 0 written, 1 unchanged\nar-XB: 0 written, 1 unchanged\n`,
      ],
      [
        'transliterated',
        ['--only', 'sr'],
        `sr: 0 written, 1 unchanged, ${named}sr-Latn: 0 written, 1 unchanged\n`,
      ],
    ] as const) {
      const root = synced(fixture);
      await translateCommand([...FLAGS, ...only, '--root', root], deps().injected);
      // A new context makes the key work in every language, and no value differs: the fake answers as before, and the transforms read the message or the source's value.
      const en = readJson<Record<string, { context: string }>>(root, 'i18n/en.json');
      (en['home.greeting'] as { context: string }).context = 'Greeting under the heading.';
      writeJson(root, 'i18n/en.json', en);
      runSync(root);
      const { injected, out } = deps();
      expect(await translateCommand([...FLAGS, ...only, '--root', root], injected)).toBe(0);
      expect(out[1]?.split('\n').slice(1).join('\n')).toBe(summary);
    }
  });

  it('--keys with --retry-disputed translates the named keys and the disputed keys', async () => {
    const root = synced();
    const first = deps({
      review: (item) =>
        item.key === 'home.greeting' ? disputing(item) : { key: item.key, result: 'pass' },
    });
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], first.injected);
    const both = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--keys', 'home.title', '--retry-disputed', '--root', root],
        both.injected,
      ),
    ).toBe(0);
    expect(
      both.client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`),
    ).toEqual(['translate home.title,home.greeting', 'review home.title,home.greeting']);
    expect(both.out[1]).toContain(
      '\nfr: 0 written, 2 unchanged, verdict native\n  unchanged, the value is the one the catalog held: home.title, home.greeting\n',
    );
  });

  it('--keys starts the language identifier for a Tier 2–3 language whose only work is the named key', async () => {
    const root = tier3With('os');
    await translateCommand([...FLAGS, '--only', 'os', '--root', root], deps().injected);
    const asked = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'os', '--keys', 'home.title', '--root', root],
        asked.injected,
      ),
    ).toBe(0);
    expect(asked.lids).toEqual([['os']]);
    expect(
      asked.client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`),
    ).toEqual(['translate home.title', 'review home.title']);
  });

  it('refuses --keys and --note it cannot run, each with its fix, before any model is asked and with no file changed', async () => {
    const root = synced();
    await translateCommand([...FLAGS, '--root', root], deps().injected);
    const lock = read(root, LOCK_FILE);
    const unnameable = (key: string, problem: string, fix: string): string =>
      `i18n: 1 problem, nothing was changed\n\n  i18n/en.json  ${key}\n    ${problem}\n    fix: ${fix}\n`;
    const cases: [string[], string][] = [
      [
        ['--note', 'too formal'],
        'gco-i18n: --note is a remark on the keys --keys names: give --keys with it\n',
      ],
      [
        ['--keys', ''],
        'gco-i18n: --keys names no key: give it keys of i18n/en.json, separated by commas\n',
      ],
      [
        ['--keys', ','],
        'gco-i18n: --keys names no key: give it keys of i18n/en.json, separated by commas\n',
      ],
      [
        ['--keys', 'home.title', '--note', '  '],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal\nand stiff'],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal\rand stiff'],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal\u2028and stiff'],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal\u2029and stiff'],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal\u0085and stiff'],
        'gco-i18n: --note is one line saying what was wrong with the named keys: give it text, with no line break\n',
      ],
      [
        ['--keys', 'home.title', '--note', '😀'.repeat(501)],
        'gco-i18n: --note is 501 characters, and it holds 500 at most: say what was wrong in one short line\n',
      ],
      [
        ['--keys', 'home.title', '--keys', 'home.greeting'],
        'gco-i18n: --keys is given more than once: name every key in one --keys, separated by commas\n',
      ],
      [
        ['--keys', 'home.title', '--note', 'too formal', '--note', 'and stiff'],
        'gco-i18n: --note is given more than once: give one line for the keys --keys names\n',
      ],
      [
        ['--keys', 'nope.key,home.title,nope.key'],
        unnameable(
          'nope.key',
          '--keys names it, and English has no such key.',
          'name keys of i18n/en.json.',
        ),
      ],
      [
        ['--keys', 'home.title,nope.key'],
        unnameable(
          'nope.key',
          '--keys names it, and English has no such key.',
          'name keys of i18n/en.json.',
        ),
      ],
      [
        ['--keys', 'brand.name'],
        unnameable(
          'brand.name',
          '--keys names it, and it is `translate: false`: every language holds a copy of the English.',
          'leave it out of --keys.',
        ),
      ],
    ];
    for (const [argv, message] of cases) {
      const refused = deps();
      let rows = 0;
      const counting: TranslateDeps = {
        ...refused.injected,
        models: (row) => ((rows += 1), refused.injected.models(row)),
      };
      expect(
        await translateCommand([...FLAGS, ...argv, '--root', root], counting),
        argv.join(' '),
      ).toBe(2);
      expect(refused.err.join(''), argv.join(' ')).toBe(`${message}${TRANSLATE_USAGE}`);
      expect([refused.client.requests, refused.out, rows], argv.join(' ')).toEqual([[], [], 0]);
      expect(read(root, LOCK_FILE)).toBe(lock);
    }
  });

  it('--keys takes spaces around its keys, and --note 500 characters counted in code points', async () => {
    const root = synced();
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], deps().injected);
    const asked = deps();
    const note = '😀'.repeat(500);
    expect(
      await translateCommand(
        [
          ...FLAGS,
          '--only',
          'fr',
          '--keys',
          ' home.title , home.greeting ',
          '--note',
          note,
          '--root',
          root,
        ],
        asked.injected,
      ),
    ).toBe(0);
    expect(asked.err).toEqual([]);
    expect(
      asked.client.requests.map(
        (r) =>
          `${r.kind} ${r.items.map((i) => `${i.key} ${String(i.earlier?.remark === note)}`).join()}`,
      ),
    ).toEqual([
      'translate home.title true,home.greeting true',
      'review home.title true,home.greeting true',
    ]);
  });

  it('--keys says what it left alone and why: a manual value, a "cannot" language, and a run no model language is in', async () => {
    const manual = synced('manual-entry');
    await translateCommand([...FLAGS, '--root', manual], deps().injected);
    const kept = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--keys', 'home.greeting', '--only', 'fr', '--root', manual],
        kept.injected,
      ),
    ).toBe(0);
    expect(kept.client.requests).toEqual([]);
    expect(kept.out[1]).toBe(
      'i18n translate: 0 calls, 0 output tokens, 0 files written\nnot translated again, "manual": fr home.greeting. A manual value is a person\'s: edit it in its catalog.\n',
    );

    const root = synced();
    await translateCommand(
      [...FLAGS, '--root', root],
      deps({
        verdict: (r) =>
          r.language === 'ru'
            ? { value: 'cannot', reason: 'no written standard' }
            : { value: 'native' },
      }).injected,
    );
    const skipped = deps();
    expect(
      await translateCommand([...FLAGS, '--keys', 'home.title', '--root', root], skipped.injected),
    ).toBe(0);
    expect(skipped.client.requests.map((r) => `${r.kind} ${r.language}`)).toEqual([
      'translate fr',
      'review fr',
    ]);
    expect(skipped.out[1]).toMatch(
      /^i18n translate: 2 calls, \d+ output tokens, 1 files written\nnot retried, verdict "cannot": ru\. Omit it in \.gco\.spec\.json, or reword the English it could not translate and run gco-i18n translate --redo ru\.\nfr: 0 written, 1 unchanged\n  unchanged, the value is the one the catalog held: home\.title\n$/,
    );
    expect(readLock(path.join(root, LOCK_FILE)).languages['ru']?.verdict?.value).toBe('cannot');

    const derived = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--keys', 'home.title', '--only', 'en-XA,ar-XB', '--root', root],
        derived.injected,
      ),
    ).toBe(0);
    expect(derived.client.requests).toEqual([]);
    const why = 'Name a language a model writes in --only; a derived language follows its source.';
    expect(derived.out[1]).toBe(
      `i18n translate: 0 calls, 0 output tokens, 0 files written\nnot translated again, no language of this run is written by a model: en-XA, ar-XB. ${why}\n`,
    );
    const none = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--keys', 'home.title', '--only', 'de', '--root', root],
        none.injected,
      ),
    ).toBe(0);
    expect(none.out[1]).toBe(
      `i18n translate: 0 calls, 0 output tokens, 0 files written\nnot translated again, no language of this run is written by a model: it covers none the product ships. ${why}\n`,
    );
    // The same runs without --keys say none of it.
    const plain = deps();
    await translateCommand([...FLAGS, '--only', 'en-XA,ar-XB', '--root', root], plain.injected);
    expect(plain.out.join('')).not.toContain('not translated again');
  });

  it('--keys alone leaves the verdict: a "cannot" on the named keys is printed as not recorded, opens no issue and exits 0', async () => {
    const root = synced();
    expect(
      await translateCommand([...FLAGS, '--only', 'fr', '--root', root], deps().injected),
    ).toBe(0);
    const reworded: NonNullable<FakeScript['translate']> = (item, request) => ({
      message: `${fakeTranslation(item.english, request.language, KEEP)}!`,
    });
    const named = deps({
      translate: reworded,
      verdict: () => ({ value: 'cannot', reason: 'no register' }),
    });
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--keys', 'home.title,legal.terms', '--root', root],
        named.injected,
      ),
    ).toBe(0);
    expect(named.out[1]).toBe(
      'i18n translate: 4 calls, 170 output tokens, 2 files written\n' +
        `fr: 2 written, 2 retried on ${RETRY_ROW}\n` +
        '  verdict cannot (no register) on the named keys alone: not recorded, the language keeps native\n',
    );
    expect([named.posts, named.err]).toEqual([[], []]);
    expect(readLock(path.join(root, LOCK_FILE)).languages['fr']?.verdict).toMatchObject({
      value: 'native',
    });
    // A language with no verdict on record keeps none: the line says so, with no reason when the reviewer gave none.
    const file = path.join(root, LOCK_FILE);
    const lock = readLock(file);
    const { verdict: _verdict, ...unjudged } = lock.languages['fr'] as LanguageRecord;
    lock.languages['fr'] = unjudged as LanguageRecord;
    writeLock(file, lock);
    const first = deps({ translate: reworded });
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--keys', 'home.title', '--root', root],
        first.injected,
      ),
    ).toBe(0);
    expect(first.out[1]).toContain('\nfr: 0 written, 1 unchanged\n');
    expect(first.out[1]).toContain(
      '\n  verdict native on the named keys alone: not recorded, the language has no verdict on record\n',
    );
    expect(readLock(file).languages['fr']?.verdict).toBeUndefined();
    // With other work of the language in the batch, the same verdict is the language's: over the threshold, exit 1.
    const mixed = deps({
      translate: reworded,
      verdict: () => ({ value: 'cannot', reason: 'no register' }),
    });
    expect(
      await translateCommand(
        [...FLAGS, '--keys', 'home.title', '--issues-dry-run', '--root', root],
        mixed.injected,
      ),
    ).toBe(1);
    expect(mixed.out[1]).toContain(
      `\nru: 5 written, 5 retried on ${RETRY_ROW}, verdict cannot\n  over the qualification threshold: a "cannot" verdict from ${RETRY_ROW}`,
    );
    expect(mixed.out[1]).toContain(
      `\nfr: 0 written, 1 unchanged, 1 retried on ${RETRY_ROW}\n  unchanged, the value is the one the catalog held: home.title\n  verdict cannot (no register) on the named keys alone: not recorded, the language has no verdict on record\n`,
    );
  });

  it('--keys naming keys with no value yet records the verdict as a plain run does: "cannot" on a new language opens the issue and exits 1', async () => {
    const root = synced();
    const named = deps({ verdict: () => ({ value: 'cannot', reason: 'no written standard' }) });
    const keys = 'home.title,home.greeting,library.count,legal.terms,seo.home.title';
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--keys', keys, '--root', root],
        named.injected,
      ),
    ).toBe(1);
    expect(named.out[1]).toBe(
      'i18n translate: 4 calls, 332 output tokens, 2 files written\n' +
        `fr: 5 written, 5 retried on ${RETRY_ROW}, verdict cannot\n` +
        `  over the qualification threshold: a "cannot" verdict from ${RETRY_ROW} (claude fable): no written standard\n`,
    );
    expect(named.posts).toHaveLength(1);
    expect(readLock(path.join(root, LOCK_FILE)).languages['fr']?.verdict).toMatchObject({
      value: 'cannot',
      reason: 'no written standard',
    });
  });

  it('--redo stands alone and names languages a model writes: anything else is a usage error before any call, with no file changed', async () => {
    const root = synced();
    const before = read(root, LOCK_FILE);
    const refusals: [string[], string][] = [
      [
        ['--redo', ','],
        '--redo names no language: give it the languages to translate again, separated by commas',
      ],
      [
        ['--redo', 'de', '--redo', 'fr'],
        '--redo is given more than once: name every language in one --redo, separated by commas',
      ],
      [
        ['--redo', 'fr', '--only', 'fr'],
        '--redo names the languages it translates again: give them to --redo alone, without --only',
      ],
      [
        ['--redo', 'fr', '--keys', 'home.title'],
        '--redo translates every key of its languages again, and --keys names some: give one of them',
      ],
      [
        ['--redo', 'fr', '--retry-disputed'],
        '--redo translates every key of its languages again, the disputed ones too: give one of them',
      ],
    ];
    for (const [flags, refusal] of refusals) {
      const run = deps();
      expect(
        await translateCommand([...FLAGS, ...flags, '--root', root], run.injected),
        flags.join(' '),
      ).toBe(2);
      expect(run.err.join(''), flags.join(' ')).toBe(`gco-i18n: ${refusal}\n${TRANSLATE_USAGE}`);
      expect(run.client.requests).toEqual([]);
    }
    const fix =
      'name languages of the product a model writes; a derived language is written again with its source.';
    const unwritten: [string, string, string][] = [
      ['de', 'i18n/de.json', '--redo names it, and the product ships no such language.'],
      ['en', 'i18n/en.json', '--redo names it, and English is the source no model writes.'],
      [
        'en-XA',
        'i18n/en-XA.json',
        '--redo names it, and it is a pseudo-locale, written from English by a transform.',
      ],
    ];
    for (const [tag, file, problem] of unwritten) {
      const run = deps();
      expect(
        await translateCommand([...FLAGS, '--redo', `fr,${tag}`, '--root', root], run.injected),
        tag,
      ).toBe(2);
      expect(run.err.join(''), tag).toBe(
        `i18n: 1 problem, nothing was changed\n\n  ${file}\n    ${problem}\n    fix: ${fix}\n${TRANSLATE_USAGE}`,
      );
      expect(run.client.requests).toEqual([]);
    }
    expect(read(root, LOCK_FILE)).toBe(before);
    expect(TRANSLATE_USAGE).toContain(
      "--redo translates every key of the languages it names again and records the run's verdict; it takes no --only, --keys or --retry-disputed",
    );
  });

  it('a run of part of a "cannot" language prints the verdict it did not record and exits 1; --redo records the whole run\'s and exits 0', async () => {
    const root = synced();
    const refused = deps({
      verdict: (r) =>
        r.language === 'fr'
          ? { value: 'cannot', reason: 'no written standard' }
          : { value: 'native' },
    });
    expect(
      await translateCommand([...FLAGS, '--issues-dry-run', '--root', root], refused.injected),
    ).toBe(1);
    const en = readJson<Record<string, { message: string }>>(root, 'i18n/en.json');
    (en['home.title'] as { message: string }).message = 'Welcome back to Nightale';
    writeJson(root, 'i18n/en.json', en);
    runSync(root);
    const partial = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--issues-dry-run', '--root', root],
        partial.injected,
      ),
    ).toBe(1);
    expect(
      partial.client.requests.map((r) => `${r.kind} ${r.items.map((i) => i.key).join()}`),
    ).toEqual(['translate home.title', 'review home.title']);
    expect(partial.out[1]?.replace(/ \d+ output tokens/, ' N output tokens')).toBe(
      'i18n translate: 2 calls, N output tokens, 2 files written\n' +
        'fr: 1 written, verdict native\n' +
        '  verdict native on part of the language: not recorded, the language keeps cannot (gco-i18n translate --redo fr judges every key)\n' +
        `  over the qualification threshold: a "cannot" verdict from ${RETRY_ROW} (claude fable): no written standard\n`,
    );
    expect(readLock(path.join(root, LOCK_FILE)).languages['fr']?.verdict).toMatchObject({
      value: 'cannot',
      reason: 'no written standard',
    });
    const all = deps();
    expect(await translateCommand([...FLAGS, '--redo', 'fr', '--root', root], all.injected)).toBe(
      0,
    );
    expect(all.client.requests.map((r) => `${r.kind} ${r.items.length}`)).toEqual([
      'translate 5',
      'review 5',
    ]);
    expect(all.out[1]).toContain('\nfr: 0 written, 5 unchanged, verdict native\n');
    expect(all.out[1]).not.toContain('not recorded');
    expect(readLock(path.join(root, LOCK_FILE)).languages['fr']?.verdict).toMatchObject({
      value: 'native',
    });
  });

  it('refuses a row the routing table does not have', async () => {
    const { injected, err } = deps();
    expect(
      await translateCommand([...FLAGS, '--category', 'nope', '--root', synced()], injected),
    ).toBe(2);
    expect(err.join('')).toMatch(
      /^gco-i18n: --category nope: nope is not a category: the categories are /,
    );
  });

  it('refuses a row label of the model layer it ran on before, and a row with no claude or codex model, before any call', async () => {
    for (const [row, message] of [
      ['high-intelligence', 'high-intelligence is not a category: the categories are '],
      ['image-high', 'image-high has no claude or codex model\n'],
    ] as const) {
      const { injected, client, err } = deps();
      expect(
        await translateCommand([...FLAGS, '--category', row, '--root', synced()], injected),
      ).toBe(2);
      expect(err.join('').startsWith(`gco-i18n: --category ${row}: ${message}`), err.join('')).toBe(
        true,
      );
      expect(err.join('').endsWith(TRANSLATE_USAGE)).toBe(true);
      expect(client.requests).toEqual([]);
    }
  });

  it('fills the product on the default row with the retry on the retry row, prints the summary, exits 0; a second run calls nothing', async () => {
    const root = synced();
    const { injected, client, out } = deps();
    expect(await translateCommand([...FLAGS, '--root', root], injected)).toBe(0);
    expect(out[0]).toBe(
      `${DEFAULT_ROW}: claude opus translates, codex gpt-6.1-sol reviews; retry ${RETRY_ROW}: claude fable translates, codex gpt-6-astra reviews\n`,
    );
    expect(out[1]).toMatch(
      /^i18n translate: 4 calls, \d+ output tokens, \d+ files written\nfr: 5 written, verdict native\nru: 5 written, verdict native\nen-XA: 5 written\nar-XB: 5 written\n$/,
    );
    expect(client.requests.map((r) => r.cell.row)).toEqual(Array(4).fill(DEFAULT_ROW));
    expect(readLock(path.join(root, LOCK_FILE)).ledger['owner-2026-09-30.a']).toMatchObject({
      calls: 4,
    });
    const again = deps();
    expect(await translateCommand([...FLAGS, '--root', root], again.injected)).toBe(0);
    expect(again.client.requests).toEqual([]);
  });

  it('--category runs every call on that row, with no retry', async () => {
    const root = synced();
    const { injected, client, out } = deps({ review: disputing });
    await translateCommand(
      [...FLAGS, '--category', RETRY_ROW, '--only', 'fr', '--root', root],
      injected,
    );
    expect(out[0]).toBe(`${RETRY_ROW}: claude fable translates, codex gpt-6-astra reviews\n`);
    expect(new Set(client.requests.map((r) => r.cell.row))).toEqual(new Set([RETRY_ROW]));
  });

  it('names the single-provider exception in the summary', async () => {
    const root = synced();
    const { injected, out } = deps({ loggedIn: ['codex'] });
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], injected);
    expect(out[0]).toBe(
      `${DEFAULT_ROW}: codex gpt-6.1-sol translates, codex gpt-6.1-sol reviews; retry ${RETRY_ROW}: codex gpt-6-astra translates, codex gpt-6-astra reviews\n`,
    );
    expect(out[1]).toContain(
      "\n  single-provider: reviewed on the translator's provider, the only one logged in or named by --providers (PD-18, PD-129)\n",
    );
  });

  it('--providers claude runs Claude only, each row reviewed by the other Claude model (PD-129); an unknown provider is a usage error', async () => {
    const root = synced();
    const { injected, client, out } = deps({ review: disputing });
    await translateCommand(
      [...FLAGS, '--providers', 'claude', '--only', 'fr', '--root', root],
      injected,
    );
    expect(out[0]).toBe(
      `${DEFAULT_ROW}: claude opus translates, claude fable reviews; retry ${RETRY_ROW}: claude fable translates, claude opus reviews\n`,
    );
    expect(new Set(client.requests.map((r) => r.cell.provider))).toEqual(new Set(['claude']));
    // Each call, review included, runs on a cell the routing table lists under the row it is labelled with.
    const table: Record<string, Awaited<ReturnType<typeof rowCells>>> = {
      [DEFAULT_ROW]: await rowCells(DEFAULT_ROW),
      [RETRY_ROW]: await rowCells(RETRY_ROW),
    };
    const onTable = (c: { row: string; provider: string; model: string }) =>
      table[c.row]?.some((m) => m.provider === c.provider && m.model === c.model) === true;
    expect(client.requests.filter((r) => !onTable(r.cell))).toEqual([]);
    expect(client.requests.some((r) => r.kind === 'review')).toBe(true);
    const fixed = deps();
    await translateCommand(
      [
        ...FLAGS,
        '--providers',
        'claude',
        '--category',
        RETRY_ROW,
        '--only',
        'fr',
        '--root',
        synced(),
      ],
      fixed.injected,
    );
    expect(fixed.out[0]).toBe(`${RETRY_ROW}: claude fable translates, claude opus reviews\n`);
    for (const value of ['', 'nope', 'claude,nope']) {
      const refused = deps();
      expect(
        await translateCommand(
          [...FLAGS, '--providers', value, '--root', synced()],
          refused.injected,
        ),
      ).toBe(2);
      expect(refused.client.requests).toEqual([]);
    }
  });

  it('refuses one --providers provider on a row with no partner row, which would review its own translation', async () => {
    const { injected, client, err } = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--providers', 'claude', '--category', 'medium', '--root', synced()],
        injected,
      ),
    ).toBe(2);
    expect(
      err
        .join('')
        .startsWith(
          `gco-i18n: --providers with one provider runs on ${DEFAULT_ROW} or ${RETRY_ROW} only, not --category medium\n`,
        ),
    ).toBe(true);
    expect(client.requests).toEqual([]);
    // A provider named twice is still one provider.
    const twice = deps();
    expect(
      await translateCommand(
        [...FLAGS, '--providers', 'claude,claude', '--category', 'medium', '--root', synced()],
        twice.injected,
      ),
    ).toBe(2);
    expect(twice.client.requests).toEqual([]);
    const both = deps();
    expect(
      await translateCommand(
        [
          ...FLAGS,
          '--providers',
          'claude,codex',
          '--category',
          'medium',
          '--only',
          'fr',
          '--root',
          synced(),
        ],
        both.injected,
      ),
    ).toBe(0);
  });

  it("lists the translator's doubt notes under their language, so the English can be clarified", async () => {
    const root = synced();
    const { injected, out } = deps({
      translate: (item, request) => ({
        message: fakeTranslation(item.english, request.language, KEEP),
        ...(item.key === 'home.title' ? { doubt: '"Home" as a page or a dwelling?' } : {}),
      }),
    });
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], injected);
    expect(out[1]).toContain('\n  doubt home.title: "Home" as a page or a dwelling?\n');
    expect(out[1]?.match(/\n {2}doubt /g)).toHaveLength(1);
  });

  it('exits 1 with nothing changed when no provider is logged in', async () => {
    const root = synced();
    const before = tree(root);
    const { injected, client, err } = deps({ loggedIn: [] });
    expect(await translateCommand([...FLAGS, '--root', root], injected)).toBe(1);
    expect(err.join('')).toBe(
      'gco-i18n: no provider CLI is logged in (claude auth status, codex login status); nothing was changed\n',
    );
    expect(client.requests).toEqual([]);
    expect(tree(root)).toEqual(before);
  });

  it('names the --providers filter when no provider it names is logged in', async () => {
    const { injected, err, client } = deps({ loggedIn: ['codex'] });
    expect(
      await translateCommand([...FLAGS, '--providers', 'claude', '--root', synced()], injected),
    ).toBe(1);
    expect(err.join('')).toMatch(/^gco-i18n: no provider in --providers claude is logged in \(/);
    expect(client.requests).toEqual([]);
  });

  it('starts language-ID only for the Tier 2–3 languages with work, and refuses, naming the download, when the model is missing', async () => {
    const root = synced('tier3');
    const { injected, lids } = deps();
    await translateCommand([...FLAGS, '--only', 'gn,uz', '--root', root], injected);
    expect(lids).toEqual([['gn']]);
    const missing = deps();
    const problems = lidProblems({ model: '/nowhere/model_v3.bin', uv: true }, ['gn']);
    const refusing: TranslateDeps = { ...missing.injected, lid: () => Promise.resolve(problems) };
    expect(
      await translateCommand([...FLAGS, '--only', 'gn', '--root', synced('tier3')], refusing),
    ).toBe(1);
    expect(missing.err.join('')).toContain(
      "curl -L --fail --create-dirs -o '/nowhere/model_v3.bin'",
    );
    expect(missing.client.requests).toEqual([]);
  });

  it('a language over the threshold: the disputes are listed, the exclusion issue is printed on a dry run, exit 1', async () => {
    const root = synced();
    const { injected, out, posts } = deps({ review: disputing });
    expect(
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--issues-dry-run', '--root', root],
        injected,
      ),
    ).toBe(1);
    const text = out.join('');
    expect(text).toContain('\n  disputed home.title: a calque\n');
    expect(text).toContain(
      `\n  over the qualification threshold: 5 failing keys: 5 of 5 keys disputed on ${RETRY_ROW} (codex gpt-6-astra)\n`,
    );
    expect(text).toContain(
      'exclusion issue (dry run): create repos/galanov-and-co/gco-devkit/issues\n',
    );
    expect(text).toContain('"title": "`fr` fails language qualification"');
    expect(posts).toEqual([]);
  });

  it('without the dry run, the issue is sent, put on the project and its URL printed', async () => {
    const root = synced();
    const { injected, out, posts, boarded } = deps({ review: disputing });
    await translateCommand([...FLAGS, '--only', 'fr', '--root', root], injected);
    expect(posts).toHaveLength(1);
    expect(boarded).toEqual(['galanov-and-co/gco-devkit#1']);
    expect(out.join('')).toContain(
      'exclusion issue: opened https://github.com/x/1; galanov-and-co/gco-devkit#1 is on the GCO Portfolio project\n',
    );
  });

  it('a repository without the label gets no issue: the run says why, keeps its files and exits 1', async () => {
    const root = synced();
    const { injected, out, err, posts, boarded } = deps({ review: disputing, label: false });
    expect(await translateCommand([...FLAGS, '--only', 'fr', '--root', root], injected)).toBe(1);
    expect(posts).toEqual([]);
    expect(boarded).toEqual([]);
    expect(out.join('')).not.toContain('exclusion issue');
    expect(err.join('')).toContain(
      'gco-i18n: fr: exclusion issue: galanov-and-co/gco-devkit has no `language-qualification` or `needs-triage` label, so no issue was opened',
    );
  });

  describe('the exclusion issue of a language shipped again, its every key refused and the verdict "cannot": the record counts the entries left', () => {
    const cannot: FakeScript = {
      translate: () => ({ message: 'Bonjour, {nom} !' }),
      verdict: () => ({ value: 'cannot', reason: 'no written standard' }),
    };
    const record = (root: string, tag: string): LanguageRecord | undefined =>
      readLock(path.join(root, LOCK_FILE)).languages[tag];

    /** The dry run's issue for `tag`: no key assessed, none failing, and the verdict; no row for a signal of entries that are gone. */
    async function expectNoSignalOfEntriesGone(root: string, tag: string): Promise<void> {
      const { injected, out, client } = deps(cannot);
      expect(
        await translateCommand(
          [...FLAGS, '--only', tag, '--issues-dry-run', '--root', root],
          injected,
        ),
      ).toBe(1);
      expect(client.requests.length).toBeGreaterThan(0);
      const text = out.join('');
      expect(text).toContain(`"title": "\`${tag}\` fails language qualification"`);
      expect(text).toContain('| Keys assessed | 0 | |');
      expect(text).toContain('| Failing keys | 0 | |');
      expect(text).toContain('| Verdict | cannot: no written standard |');
      expect(text).not.toContain('Keys failing language-ID');
      expect(text).not.toContain('Keys disputed after their last review round');
      expect(record(root, tag)).toEqual({
        keys: 0,
        failing: 0,
        verdict: expect.objectContaining({ value: 'cannot' }) as unknown,
      });
      expect(
        Object.values(readLock(path.join(root, LOCK_FILE)).entries[tag] ?? {}).filter(
          (entry) => entry.kind === 'model',
        ),
      ).toEqual([]);
    }

    it('with language-ID failures on record', async () => {
      const root = synced('tier3');
      await translate(root, {
        client: fakeClient({ keep: KEEP }),
        cells: CELLS,
        only: ['gn'],
        lid: fakeLid('gn', () => 'eng_Latn'),
      });
      expect(record(root, 'gn')).toMatchObject({ keys: 5, failing: 5, lid: { failed: 5 } });
      const ship = (on: boolean): void => {
        const spec = readJson<{ components: { i18n: { add: string[] } }[] }>(
          root,
          '.gco.spec.json',
        );
        const component = spec.components[0] as { i18n: { add: string[] } };
        component.i18n.add = [
          ...component.i18n.add.filter((tag) => tag !== 'gn'),
          ...(on ? ['gn'] : []),
        ];
        writeJson(root, '.gco.spec.json', spec);
        runSync(root);
      };
      ship(false);
      rmSync(path.join(root, 'i18n/gn.json'));
      ship(true);
      expect(record(root, 'gn')).toMatchObject({ keys: 5, lid: { failed: 5 } });
      await expectNoSignalOfEntriesGone(root, 'gn');
    });

    it('with disputed keys on record', async () => {
      const root = synced();
      await translateCommand(
        [...FLAGS, '--only', 'fr', '--issues-dry-run', '--root', root],
        deps({ review: disputing }).injected,
      );
      expect(record(root, 'fr')).toMatchObject({ keys: 5, failing: 5, disputed: { count: 5 } });
      const ship = (on: boolean): void => {
        const spec = readJson<{ i18n: { omit: string[] } }>(root, '.gco.spec.json');
        spec.i18n.omit = [...spec.i18n.omit.filter((tag) => tag !== 'fr'), ...(on ? [] : ['fr'])];
        writeJson(root, '.gco.spec.json', spec);
        runSync(root);
      };
      ship(false);
      rmSync(path.join(root, 'i18n/fr.json'));
      ship(true);
      expect(record(root, 'fr')).toMatchObject({ keys: 5, disputed: { count: 5 } });
      await expectNoSignalOfEntriesGone(root, 'fr');
    });

    it('the control: a language never translated', async () => {
      const root = synced('tier3');
      expect(record(root, 'gn')).toBeUndefined();
      await expectNoSignalOfEntriesGone(root, 'gn');
    });
  });

  it('a run stopped at its cap prints the abort and exits 1', async () => {
    const root = synced();
    const { injected, err } = deps();
    expect(
      await translateCommand(
        ['--go-ahead', 'g1', '--max-calls', '1', '--max-output-tokens', '100000', '--root', root],
        injected,
      ),
    ).toBe(1);
    expect(err.join('')).toMatch(/^gco-i18n: stopped: go-ahead g1 is spent: 1 of 1 calls/);
  });
});

describe('gco-i18n translate where the project does not install the agent', () => {
  const REFUSAL =
    'gco-i18n: translate needs @galanov-and-co/agent, which this project does not install; nothing was changed';
  /** Dependencies whose `ready` refuses; reading a row or making the client, which need the agent, fails the test. */
  function absent() {
    const made = deps({ refusal: REFUSAL });
    const reached = (what: string) => () =>
      Promise.reject(new Error(`${what} was reached with the agent absent`));
    return {
      ...made,
      injected: { ...made.injected, models: reached('the row'), client: reached('the client') },
    };
  }

  it('--help still prints the usage and exits 0', async () => {
    const { injected, out, err } = absent();
    expect(await translateCommand(['--help'], injected)).toBe(0);
    expect([out.join(''), err.join('')]).toEqual([TRANSLATE_USAGE, '']);
  });

  it('a usage error found before the row is read still exits 2: a required flag missing, or an unknown --category with one --providers', async () => {
    for (const argv of [
      [],
      ['--go-ahead', 'a', '--max-calls', '2'],
      ['--max-calls', '2', '--max-output-tokens', '2'],
    ]) {
      const { injected, err } = absent();
      expect(await translateCommand(argv, injected), argv.join(' ')).toBe(2);
      expect(err.join('')).toBe(TRANSLATE_USAGE);
    }
    const { injected, err } = absent();
    expect(
      await translateCommand(
        [...FLAGS, '--category', 'nope', '--providers', 'claude', '--root', synced()],
        injected,
      ),
    ).toBe(2);
    expect(err.join('')).toBe(
      `gco-i18n: --providers with one provider runs on ${DEFAULT_ROW} or ${RETRY_ROW} only, not --category nope\n${TRANSLATE_USAGE}`,
    );
  });

  it('a run given its three required flags gets the refusal on one line and exit 1, an unknown --category included; no file and no ledger row is written', async () => {
    for (const argv of [
      [],
      ['--category', 'nope'],
      ['--providers', 'claude'],
      ['--providers', 'claude', '--category', RETRY_ROW],
      ['--only', 'fr', '--keys', 'home.title'],
    ]) {
      const root = synced();
      const before = tree(root);
      const { injected, out, err } = absent();
      expect(
        await translateCommand([...FLAGS, ...argv, '--root', root], injected),
        argv.join(' '),
      ).toBe(1);
      expect([out, err], argv.join(' ')).toEqual([[], [`${REFUSAL}\n`]]);
      expect(tree(root)).toEqual(before);
      expect(Object.keys(before)).toContain(LOCK_FILE);
      expect(readLock(path.join(root, LOCK_FILE)).ledger).toEqual({});
    }
  });
});

describe('gco-i18n translate where the project does not install the harness package of a provider it runs on', () => {
  const REFUSAL =
    'gco-i18n: translate runs on codex through @galanov-and-co/agent-codex, which this project does not install; nothing was changed';

  it('asks for the packages of the logged-in providers the run is on, after the row is read, and refuses on one line with exit 1; no file and no ledger row is written', async () => {
    for (const [argv, loggedIn, asked] of [
      [[], ['claude', 'codex'], ['claude', 'codex']],
      [['--providers', 'codex'], ['claude', 'codex'], ['codex']],
      [[], ['codex'], ['codex']],
    ] as [string[], Provider[], Provider[]][]) {
      const root = synced();
      const before = tree(root);
      const seen: (readonly Provider[])[] = [];
      const { injected, client, out, err } = deps({
        loggedIn,
        harnessRefusal: (providers) => (seen.push(providers), REFUSAL),
      });
      expect(
        await translateCommand([...FLAGS, ...argv, '--root', root], injected),
        argv.join(' '),
      ).toBe(1);
      expect(seen).toEqual([asked]);
      expect([out, err], argv.join(' ')).toEqual([[], [`${REFUSAL}\n`]]);
      expect(client.requests).toEqual([]);
      expect(tree(root)).toEqual(before);
      expect(readLock(path.join(root, LOCK_FILE)).ledger).toEqual({});
    }
  });

  it('runs where every package asked for is installed, and asks for none where no provider is logged in', async () => {
    const seen: (readonly Provider[])[] = [];
    const made = deps({
      loggedIn: ['claude'],
      harnessRefusal: (providers) => (seen.push(providers), undefined),
    });
    expect(
      await translateCommand([...FLAGS, '--only', 'fr', '--root', synced()], made.injected),
    ).toBe(0);
    expect(seen).toEqual([['claude']]);
    const none = deps({ loggedIn: [], harnessRefusal: () => REFUSAL });
    expect(await translateCommand([...FLAGS, '--root', synced()], none.injected)).toBe(1);
    expect(none.err.join('')).toBe(
      'gco-i18n: no provider CLI is logged in (claude auth status, codex login status); nothing was changed\n',
    );
  });
});
