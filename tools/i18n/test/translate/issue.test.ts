import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { fakeClient } from '../../src/translate/client.js';
import type { ReviewItem } from '../../src/translate/client.js';
import { fileExclusion, ghTransport, ISSUE_LABEL, issueBody, issueTitle } from '../../src/translate/issue.js';
import type { Evidence, GitHub } from '../../src/translate/issue.js';
import { translate } from '../../src/translate/run.js';
import { copyFixture, FIXTURES, runSync } from '../helpers.js';
import { CELLS, KEEP } from './prompts.js';

/** Recorded 2026-09-30 from the REST API: the label search (empty) and an open-issues page, trimmed to the fields read. */
const recorded = (name: string): unknown[] => JSON.parse(readFileSync(path.join(FIXTURES, '..', 'github', name), 'utf8')) as unknown[];
const SEARCH = 'repos/galanov-and-co/gco-devkit/issues?labels=language-qualification&state=open&per_page=100&page=';

/** Replays `pages` of the label search; records every call. */
function replay(pages: readonly unknown[][]): GitHub & { calls: string[]; posts: unknown[] } {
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
      return Promise.resolve({ html_url: 'https://github.com/galanov-and-co/gco-devkit/issues/9999' });
    },
  };
}

const EVIDENCE: Evidence = {
  product: 'nightale',
  tag: 'gn',
  over: '6 failing keys: 6 of 40 keys fail language-ID on high-intelligence (claude opus)',
  record: {
    keys: 40,
    failing: 6,
    lid: { row: 'high-intelligence', provider: 'claude', model: 'opus', failed: 6 },
    disputed: { row: 'high-intelligence', provider: 'codex', model: 'gpt-5.6-sol', count: 1 },
    verdict: { row: 'high-intelligence', provider: 'codex', model: 'gpt-5.6-sol', value: 'usable', reason: 'stiff' },
  },
  failing: [{ key: 'home.title', reason: 'language-ID read grn_Latn' }],
  date: '2026-09-30',
};

/** The recorded open-issues page with one issue retitled as `gn`'s: the shape GitHub returns, the dedup case. */
function withExisting(): unknown[] {
  const page = recorded('issues-open-page.json') as { number: number; title: string }[];
  return page.map((issue, i) => (i === 1 ? { ...issue, title: issueTitle('gn'), labels: [{ name: ISSUE_LABEL }] } : issue));
}

describe('exclusion issue', () => {
  it('a dry run with no open issue returns the create request and sends nothing', async () => {
    const github = replay([recorded('issues-language-qualification.json')]);
    const action = await fileExclusion(github, EVIDENCE, { dryRun: true });
    expect(action).toEqual({
      action: 'create',
      path: 'repos/galanov-and-co/gco-devkit/issues',
      payload: { title: '`gn` fails language qualification', body: issueBody(EVIDENCE), labels: ['language-qualification'] },
      sent: false,
    });
    expect(github.calls).toEqual([`GET ${SEARCH}1`]);
  });

  it('an open issue with the label and the tag\'s title gets a comment instead (dedup)', async () => {
    const github = replay([withExisting()]);
    const existing = (withExisting()[1] as { number: number }).number;
    const action = await fileExclusion(github, EVIDENCE, { dryRun: true });
    expect(action).toMatchObject({ action: 'comment', number: existing, path: `repos/galanov-and-co/gco-devkit/issues/${existing}/comments`, sent: false });
    expect(action.payload).toEqual({ body: issueBody(EVIDENCE) });
    // Another language's title does not match.
    expect((await fileExclusion(github, { ...EVIDENCE, tag: 'ace' }, { dryRun: true })).action).toBe('create');
  });

  it('reads every page of the search; a pull request never matches', async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: `other ${i}` }));
    const pr = { number: 500, title: issueTitle('gn'), pull_request: { url: 'x' } };
    const github = replay([filler, [pr, { number: 501, title: issueTitle('gn') }]]);
    expect(await fileExclusion(github, EVIDENCE, { dryRun: true })).toMatchObject({ action: 'comment', number: 501 });
    expect(github.calls).toEqual([`GET ${SEARCH}1`, `GET ${SEARCH}2`]);
  });

  it('a live run posts the request and returns the URL', async () => {
    const github = replay([[]]);
    const action = await fileExclusion(github, EVIDENCE, { dryRun: false });
    expect(github.calls.at(-1)).toBe('POST repos/galanov-and-co/gco-devkit/issues');
    expect(github.posts).toEqual([action.payload]);
    expect(action).toMatchObject({ sent: true, url: 'https://github.com/galanov-and-co/gco-devkit/issues/9999' });
  });

  it('the body carries the product, the reason, each signal with its cell and the failing keys', () => {
    const body = issueBody(EVIDENCE);
    expect(body).toContain('`gn` is over the qualification threshold in nightale (gco-i18n translate, 2026-09-30): 6 failing keys');
    expect(body).toContain('| Language-ID failures | 6 | high-intelligence (claude opus) |');
    expect(body).toContain('| Disputed after two rounds | 1 | high-intelligence (codex gpt-5.6-sol) |');
    expect(body).toContain('| Verdict | usable: stiff | high-intelligence (codex gpt-5.6-sol) |');
    expect(body).toContain('- `home.title`: language-ID read grn_Latn');
  });

  it('an over-threshold run produces the payload (dry run)', async () => {
    const root = copyFixture('web-only');
    runSync(root);
    const review = (item: ReviewItem) => ({ key: item.key, result: 'corrected' as const, message: item.translation, reason: 'a calque' });
    const result = await translate(root, { client: fakeClient({ keep: KEEP, review }), cells: CELLS, only: ['fr'] });
    const fr = result.languages['fr'];
    expect(fr?.over).toBeDefined();
    const github = replay([[]]);
    const evidence = { product: 'web-only', tag: 'fr', over: fr?.over as string, record: { keys: 5, failing: 5 }, failing: fr?.disputed ?? [], date: '2026-09-30' };
    const action = await fileExclusion(github, evidence, { dryRun: true });
    expect(action.payload['title']).toBe('`fr` fails language qualification');
    expect(action.payload['body']).toContain(fr?.over);
    expect(github.posts).toEqual([]);
  });

  it('the gh transport runs gh api, POSTing the body on stdin', async () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'gco-i18n-gh-'));
    const log = path.join(bin, 'log');
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\ncat >> '${log}'\necho '{"html_url":"u"}'\n`);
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
    expect(readFileSync(log, 'utf8')).toBe('api repos/o/r/issues\napi -X POST repos/o/r/issues --input -\n{"title":"t"}');
  });
});
