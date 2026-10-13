import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { loadSchema } from '@galanov-and-co/issues';
import { describe, expect, it } from 'vitest';

import { overThreshold } from '../../src/check/qualify.js';
import { fakeClient } from '../../src/translate/client.js';
import type { ReviewItem } from '../../src/translate/client.js';
import {
  fileExclusion,
  ghTransport,
  ISSUE_LABEL_KEY,
  issueBody,
  issueTitle,
  vocabulary,
} from '../../src/translate/issue.js';
import type { Evidence, GitHub } from '../../src/translate/issue.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, FIXTURES, runSync } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';
import { DEFAULT_ROW, RETRY_ROW } from '../../src/translate/route.js';

/** Recorded 2026-09-30 from the REST API: the label search (empty) and an open-issues page, trimmed to the fields read. */
const recorded = (name: string): unknown[] =>
  JSON.parse(readFileSync(path.join(FIXTURES, '..', 'github', name), 'utf8')) as unknown[];
const SEARCH =
  'repos/galanov-and-co/gco-devkit/issues?labels=language-qualification&state=open&per_page=100&page=';

/** Replays `pages` of the label search; records every call. The repository carries every label but the `missing`. */
function replay(
  pages: readonly unknown[][],
  missing: readonly string[] = [],
): GitHub & { calls: string[]; posts: unknown[] } {
  const calls: string[] = [];
  const posts: unknown[] = [];
  return {
    calls,
    posts,
    get(p) {
      calls.push(`GET ${p}`);
      const page = Number(p.slice(SEARCH.length));
      return Promise.resolve(p.startsWith(SEARCH) ? (pages[page - 1] ?? []) : []);
    },
    post(p, body) {
      calls.push(`POST ${p}`);
      posts.push(body);
      return Promise.resolve({
        html_url: 'https://github.com/galanov-and-co/gco-devkit/issues/9999',
        number: 9999,
      });
    },
    hasLabel(repo, name) {
      calls.push(`LABEL ${repo} ${name}`);
      return Promise.resolve(!missing.includes(name));
    },
    board(issue) {
      calls.push(`BOARD ${issue}`);
      return Promise.resolve();
    },
  };
}

/** The names the tool reads from the schema by key, pinned here: a rename in the schema fails these tests. */
const ISSUE_LABEL = 'language-qualification';
const TRIAGE_LABEL = 'needs-triage';
const TYPE = 'Task';

const LABELS = [
  'LABEL repos/galanov-and-co/gco-devkit language-qualification',
  'LABEL repos/galanov-and-co/gco-devkit needs-triage',
];

const EVIDENCE: Evidence = {
  product: 'nightale',
  tag: 'gn',
  over: `6 failing keys: 6 of 40 keys fail language-ID on ${DEFAULT_ROW} (claude opus)`,
  record: {
    keys: 40,
    failing: 6,
    lid: { row: DEFAULT_ROW, provider: 'claude', model: 'opus', failed: 6 },
    disputed: { row: DEFAULT_ROW, provider: 'codex', model: 'gpt-6.1-sol', count: 1 },
    verdict: {
      row: DEFAULT_ROW,
      provider: 'codex',
      model: 'gpt-6.1-sol',
      value: 'usable',
      reason: 'stiff',
    },
  },
  failing: [{ key: 'home.title', reason: 'language-ID read grn_Latn' }],
  date: '2026-09-30',
};

/** The recorded open-issues page with one issue retitled as `gn`'s: the shape GitHub returns, the dedup case. */
function withExisting(): unknown[] {
  const page = recorded('issues-open-page.json') as { number: number; title: string }[];
  return page.map((issue, i) =>
    i === 1 ? { ...issue, title: issueTitle('gn'), labels: [{ name: ISSUE_LABEL }] } : issue,
  );
}

describe('exclusion issue', () => {
  it('a dry run with no open issue returns the create request and sends nothing', async () => {
    const github = replay([recorded('issues-language-qualification.json')]);
    const action = await fileExclusion(github, EVIDENCE, { dryRun: true });
    expect(action).toEqual({
      action: 'create',
      path: 'repos/galanov-and-co/gco-devkit/issues',
      payload: {
        title: '`gn` fails language qualification',
        body: issueBody(EVIDENCE),
        labels: ['language-qualification', 'needs-triage'],
        type: 'Task',
      },
      sent: false,
    });
    expect(github.calls).toEqual([...LABELS, `GET ${SEARCH}1`]);
  });

  it("an open issue with the label and the tag's title gets a comment instead (dedup)", async () => {
    const github = replay([withExisting()]);
    const existing = (withExisting()[1] as { number: number }).number;
    const action = await fileExclusion(github, EVIDENCE, { dryRun: true });
    expect(action).toMatchObject({
      action: 'comment',
      number: existing,
      path: `repos/galanov-and-co/gco-devkit/issues/${existing}/comments`,
      sent: false,
    });
    expect(action.payload).toEqual({ body: issueBody(EVIDENCE) });
    // Another language's title does not match.
    expect(
      (await fileExclusion(github, { ...EVIDENCE, tag: 'ace' }, { dryRun: true })).action,
    ).toBe('create');
  });

  it('reads every page of the search; a pull request never matches', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: `other ${i}` }));
    const pr = { number: 500, title: issueTitle('gn'), pull_request: { url: 'x' } };
    const github = replay([filler, [pr, { number: 501, title: issueTitle('gn') }]]);
    expect(await fileExclusion(github, EVIDENCE, { dryRun: true })).toMatchObject({
      action: 'comment',
      number: 501,
    });
    expect(github.calls).toEqual([...LABELS, `GET ${SEARCH}1`, `GET ${SEARCH}2`]);
  });

  it('a live run posts the request, puts the new issue on the project and returns the URL', async () => {
    const github = replay([[]]);
    const action = await fileExclusion(github, EVIDENCE, { dryRun: false });
    expect(github.calls.slice(-2)).toEqual([
      'POST repos/galanov-and-co/gco-devkit/issues',
      'BOARD galanov-and-co/gco-devkit#9999',
    ]);
    expect(github.posts).toEqual([action.payload]);
    expect(action).toMatchObject({
      sent: true,
      url: 'https://github.com/galanov-and-co/gco-devkit/issues/9999',
      boarded: 'galanov-and-co/gco-devkit#9999',
    });
  });

  it('a live comment puts the open issue on the project too (issues add leaves one already there as it is)', async () => {
    const github = replay([withExisting()]);
    const existing = (withExisting()[1] as { number: number }).number;
    const action = await fileExclusion(github, EVIDENCE, { dryRun: false });
    expect(github.calls.at(-1)).toBe(`BOARD galanov-and-co/gco-devkit#${String(existing)}`);
    expect(action.boarded).toBe(`galanov-and-co/gco-devkit#${String(existing)}`);
  });

  it('a repository without either label gets no request at all, dry run or not, so GitHub never makes a label (PD-93)', async () => {
    const cases: [string[], string][] = [
      [
        [ISSUE_LABEL],
        "has no `language-qualification` label, so no issue was opened: it is declared in @galanov-and-co/issues' issue-schema.yaml, and `pnpm exec issues schema apply --apply` makes it",
      ],
      [[TRIAGE_LABEL], 'has no `needs-triage` label, so no issue was opened: it is declared'],
      [
        [ISSUE_LABEL, TRIAGE_LABEL],
        'has no `language-qualification` or `needs-triage` label, so no issue was opened: they are declared',
      ],
    ];
    for (const [missing, message] of cases) {
      for (const dryRun of [true, false]) {
        const github = replay([[]], missing);
        await expect(fileExclusion(github, EVIDENCE, { dryRun })).rejects.toThrow(
          `galanov-and-co/gco-devkit ${message}`,
        );
        expect(github.calls).toEqual(LABELS);
        expect(github.posts).toEqual([]);
      }
    }
  });

  it('a new issue carries needs-triage beside its own label and the Task type, as a capture does; a comment relabels nothing (PD-93 addendum)', async () => {
    const created = replay([[]]);
    await fileExclusion(created, EVIDENCE, { dryRun: false });
    expect(created.posts).toEqual([
      expect.objectContaining({ labels: [ISSUE_LABEL, TRIAGE_LABEL], type: TYPE }),
    ]);
    const commented = replay([withExisting()]);
    await fileExclusion(commented, EVIDENCE, { dryRun: false });
    expect(commented.posts).toEqual([{ body: issueBody(EVIDENCE) }]);
  });

  it("the labels and the type are the shipped issue schema's, read by key, and each names automation among its writers", async () => {
    expect(await vocabulary()).toEqual({ label: ISSUE_LABEL, triage: TRIAGE_LABEL, type: TYPE });
    const schema = loadSchema();
    expect(schema.labels.find((label) => label.key === ISSUE_LABEL_KEY)).toMatchObject({
      name: ISSUE_LABEL,
      scope: 'all',
      verify: 'exists',
      appliedBy: ['github'],
    });
    const triage = schema.labels.find((label) => label.name === TRIAGE_LABEL);
    expect(triage).toMatchObject({ scope: 'all', verify: 'exists' });
    expect(triage?.appliedBy).toEqual(['capture', 'github']);
    expect(schema.issueTypes.find((type) => type.name === TYPE)?.writtenBy).toEqual([
      'capture',
      'github',
    ]);
  });

  it("a project add that fails rejects naming the issue it opened, its URL and how to add it, then the add's own error", async () => {
    const failed = new Error(
      'issues add --issue galanov-and-co/gco-devkit#9999 exited 2:\nNothing was written',
    );
    const created = { ...replay([[]]), board: () => Promise.reject(failed) };
    await expect(fileExclusion(created, EVIDENCE, { dryRun: false })).rejects.toThrow(
      'galanov-and-co/gco-devkit#9999 (https://github.com/galanov-and-co/gco-devkit/issues/9999) was opened, but it is not on the GCO Portfolio project: ' +
        'add it with `pnpm exec issues add --issue galanov-and-co/gco-devkit#9999`.\n' +
        'issues add --issue galanov-and-co/gco-devkit#9999 exited 2:\nNothing was written',
    );
    expect(created.posts).toHaveLength(1);
    const existing = (withExisting()[1] as { number: number }).number;
    const commented = { ...replay([withExisting()]), board: () => Promise.reject(failed) };
    await expect(fileExclusion(commented, EVIDENCE, { dryRun: false })).rejects.toThrow(
      `galanov-and-co/gco-devkit#${String(existing)} (https://github.com/galanov-and-co/gco-devkit/issues/${String(existing)}) got the evidence as a comment, but it is not on the GCO Portfolio project`,
    );
  });

  it('the body carries the product, the reason, each signal with its cell and the failing keys', () => {
    const body = issueBody(EVIDENCE);
    expect(body).toContain(
      '`gn` is over the qualification threshold in nightale (gco-i18n translate, 2026-09-30): 6 failing keys',
    );
    expect(body).toContain(`| Keys failing language-ID | 6 | ${DEFAULT_ROW} (claude opus) |`);
    // True of a key reviewed in two rounds on the default row and of one reviewed in one on the retry row.
    expect(body).toContain(
      `| Keys disputed after their last review round | 1 | ${DEFAULT_ROW} (codex gpt-6.1-sol) |`,
    );
    expect(body).toContain(`| Verdict | usable: stiff | ${DEFAULT_ROW} (codex gpt-6.1-sol) |`);
    expect(body).toContain('- `home.title`: language-ID read grn_Latn');
  });

  it('lists a key failing language-ID and disputed once, with both reasons', () => {
    const failing = [
      { key: 'home.title', reason: 'language-ID read grn_Latn' },
      { key: 'home.body', reason: 'a calque' },
      { key: 'home.title', reason: 'wrong register' },
    ];
    const lines = issueBody({ ...EVIDENCE, record: { ...EVIDENCE.record, failing: 2 }, failing })
      .split('\n')
      .filter((line) => line.startsWith('- `'));
    expect(lines).toEqual([
      '- `home.title`: language-ID read grn_Latn; wrong register',
      '- `home.body`: a calque',
    ]);
  });

  // D1: the reason is a model's text. It keeps a closing mark of its own and takes a full stop when it has none.
  const reasons: [string, string][] = [
    ['thin data.', 'thin data.'],
    ['thin data...', 'thin data...'],
    ['thin data!', 'thin data!'],
    ['thin data?', 'thin data?'],
    ['it is "thin."', 'it is "thin."'],
    ['thin (very.)', 'thin (very.)'],
    ['thin data…', 'thin data…'],
    ['thin data. ', 'thin data.'],
    ['thin data.\n', 'thin data.'],
    ['thin data', 'thin data.'],
    ['   ', ''],
  ];
  for (const [reason, end] of reasons) {
    it(`closes its first line once for a "cannot" reason of ${JSON.stringify(reason)}`, () => {
      const record = {
        keys: 19,
        failing: 0,
        verdict: {
          row: RETRY_ROW,
          provider: 'claude',
          model: 'fable',
          value: 'cannot' as const,
          reason,
        },
      };
      const first = issueBody({
        ...EVIDENCE,
        record,
        over: overThreshold(record) as string,
        failing: [],
      }).split('\n')[0];
      const from = `a "cannot" verdict from ${RETRY_ROW} (claude fable)`;
      expect(first?.slice(first.indexOf(from))).toBe(end === '' ? `${from}.` : `${from}: ${end}`);
    });
  }

  it('keeps a verdict reason holding a pipe or a line break in its one table cell', () => {
    const reason = 'thin data | no standard\nreview it\r\n\nwith a speaker';
    const record = {
      keys: 19,
      failing: 0,
      verdict: {
        row: RETRY_ROW,
        provider: 'claude',
        model: 'fable',
        value: 'cannot' as const,
        reason,
      },
    };
    const body = issueBody({
      ...EVIDENCE,
      record,
      over: overThreshold(record) as string,
      failing: [],
    });
    const table = body.split('\n').filter((line) => line.startsWith('|'));
    expect(table).toEqual([
      '| Signal | Value | Cell |',
      '|---|---|---|',
      '| Keys assessed | 19 | |',
      '| Failing keys | 0 | |',
      `| Verdict | cannot: thin data \\| no standard review it with a speaker | ${RETRY_ROW} (claude fable) |`,
    ]);
  });

  it('names the unit of every count in its table: keys, never passages', () => {
    const rows = issueBody(EVIDENCE)
      .split('\n')
      .filter(
        (line) =>
          line.startsWith('| ') && !line.startsWith('| Signal') && !line.startsWith('| Verdict'),
      )
      .map((line) => line.split(' | ')[0]?.slice(2));
    expect(rows).toEqual([
      'Keys assessed',
      'Failing keys',
      'Keys failing language-ID',
      'Keys disputed after their last review round',
    ]);
  });

  it('names the run that found it, and the owner rules on it unless a ruling already stands', () => {
    const body = issueBody(EVIDENCE);
    expect(body).toContain(
      'The owner rules on it. Excluding gn is a registry PR adding its `excluded` entry, which closes this issue.',
    );
    const ruled = issueBody({
      ...EVIDENCE,
      source: 'Phase 12 drill, go-ahead p12-rereview-2026-10-05',
      ruled: 'decisions.md PD-133',
    });
    expect(ruled).toContain(
      '`gn` is over the qualification threshold in nightale (Phase 12 drill, go-ahead p12-rereview-2026-10-05, 2026-09-30)',
    );
    expect(ruled).not.toContain('gco-i18n translate');
    expect(ruled).toContain(
      'gn is excluded under decisions.md PD-133. The registry PR adding its `excluded` entry closes this issue.',
    );
    expect(ruled).not.toContain('The owner rules on it');
  });

  it('ends its first line with one full stop when a "cannot" verdict\'s own reason already ends a sentence, and lists no keys when none fails', () => {
    // The shape translate files for a language every key of which passed review: the reason is the model's sentence.
    const verdict = {
      row: RETRY_ROW,
      provider: 'claude',
      model: 'fable',
      value: 'cannot',
      reason: 'My grammar is unreliable. A speaker should review before shipping.',
    } as const;
    const record = {
      keys: 19,
      failing: 0,
      disputed: { row: DEFAULT_ROW, provider: 'claude', model: 'opus', count: 0 },
      verdict,
    };
    const body = issueBody({
      ...EVIDENCE,
      tag: 'kbp',
      over: overThreshold(record) as string,
      record,
      failing: [],
    });
    expect(body.split('\n')[0]).toBe(
      `\`kbp\` is over the qualification threshold in nightale (gco-i18n translate, 2026-09-30): a "cannot" verdict from ${RETRY_ROW} (claude fable): ` +
        'My grammar is unreliable. A speaker should review before shipping.',
    );
    expect(body).toContain('| Failing keys | 0 | |');
    expect(body).not.toContain('Failing keys in this run');
  });

  it('an over-threshold run produces the payload (dry run)', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const review = (item: ReviewItem) => ({
      key: item.key,
      result: 'corrected' as const,
      message: item.translation,
      reason: 'a calque',
    });
    const result = await translate(root, {
      client: fakeClient({ keep: KEEP, review }),
      cells: CELLS,
      only: ['fr'],
    });
    const fr = result.languages['fr'];
    expect(fr?.over).toBeDefined();
    const github = replay([[]]);
    const evidence = {
      product: 'web-only',
      tag: 'fr',
      over: fr?.over as string,
      record: { keys: 5, failing: 5 },
      failing: fr?.disputed ?? [],
      date: '2026-09-30',
    };
    const action = await fileExclusion(github, evidence, { dryRun: true });
    expect(action.payload['title']).toBe('`fr` fails language qualification');
    expect(action.payload['body']).toContain(fr?.over);
    expect(github.posts).toEqual([]);
  });

  it('the gh transport reads a label as present, as absent on HTTP 404, and fails on any other error', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'gco-i18n-gh-'));
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\ncase "$2" in\n*/present) echo '{"name":"present"}' ;;\n*/absent) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;\n*) echo 'gh: Server Error (HTTP 502)' >&2; exit 1 ;;\nesac\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const saved = process.env['PATH'];
    process.env['PATH'] = `${bin}:${saved ?? ''}`;
    try {
      const github = ghTransport();
      expect(await github.hasLabel('repos/o/r', 'present')).toBe(true);
      expect(await github.hasLabel('repos/o/r', 'absent')).toBe(false);
      await expect(github.hasLabel('repos/o/r', 'broken')).rejects.toThrow('HTTP 502');
    } finally {
      process.env['PATH'] = saved;
    }
  });

  it('the gh transport puts an issue on the project through @galanov-and-co/issues add, and rejects with its log when it fails', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'gco-i18n-gh-'));
    const log = path.join(bin, 'log');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\necho 'gh: Bad credentials (HTTP 401)' >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const saved = process.env['PATH'];
    process.env['PATH'] = `${bin}:${saved ?? ''}`;
    try {
      await expect(ghTransport().board('galanov-and-co/gco-devkit#9999')).rejects.toThrow(
        /^issues add --issue galanov-and-co\/gco-devkit#9999 exited [12]:\n[\s\S]*HTTP 401/,
      );
    } finally {
      process.env['PATH'] = saved;
    }
    const first = readFileSync(log, 'utf8').split('\n')[0] as string;
    expect(first).toMatch(/^api graphql /);
    expect(first).toContain('gco-devkit');
    expect(first).toContain('9999');
  });

  it('the gh transport runs gh api, POSTing the body on stdin', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'gco-i18n-gh-'));
    const log = path.join(bin, 'log');
    writeFileSync(
      path.join(bin, 'gh'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncat >> '${log}'\necho '{"html_url":"u"}'\n`,
    );
    chmodSync(path.join(bin, 'gh'), 0o755);
    const saved = process.env['PATH'];
    process.env['PATH'] = `${bin}:${saved ?? ''}`;
    try {
      const github = ghTransport();
      expect(await github.get('repos/o/r/issues')).toEqual({ html_url: 'u' });
      await github.post('repos/o/r/issues', { title: 't' });
    } finally {
      process.env['PATH'] = saved;
    }
    expect(readFileSync(log, 'utf8')).toBe(
      'api repos/o/r/issues\napi -X POST repos/o/r/issues --input -\n{"title":"t"}',
    );
  });
});
