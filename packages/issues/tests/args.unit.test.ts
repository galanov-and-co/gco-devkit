import { describe, expect, it } from 'vitest';

import { citesIssue, dedupeMatches, flagEnabled, parseArgs, parseIssueRef, renderCaptureBody } from '../src/args.js';

describe('parseArgs', () => {
  it('reads the verb, --key value, --key=value and boolean flags', () => {
    const parsed = parseArgs(['capture', '--title', 'A thing', '--repo=gco-wiki', '--force']);
    expect(parsed.verb).toBe('capture');
    expect(parsed.flags['title']).toBe('A thing');
    expect(parsed.flags['repo']).toBe('gco-wiki');
    expect(parsed.flags['force']).toBe(true);
    expect(parsed.unknown).toEqual([]);
  });

  it('collects positional junk as unknown so a typo cannot fall through to a default', () => {
    expect(parseArgs(['set', 'oops', '--priority', 'P1']).unknown).toEqual(['oops']);
  });

  it('reports a missing verb rather than inventing one', () => {
    expect(parseArgs([]).verb).toBe('');
  });

  it('treats a --flag followed by another --flag as boolean', () => {
    const parsed = parseArgs(['set', '--force', '--priority', 'P0']);
    expect(parsed.flags['force']).toBe(true);
    expect(parsed.flags['priority']).toBe('P0');
  });
});

describe('parseIssueRef', () => {
  it.each([
    ['galanov-and-co/gco-wiki#12', 'galanov-and-co', 'gco-wiki', 12],
    ['gco-wiki#12', 'galanov-and-co', 'gco-wiki', 12],
    ['https://github.com/galanov-and-co/gco-wiki/issues/12', 'galanov-and-co', 'gco-wiki', 12],
  ])('accepts %s', (ref, owner, repo, number) => {
    const parsed = parseIssueRef({ ref, owner: 'galanov-and-co' });
    expect(parsed).toMatchObject({ ok: true, owner, repo, number });
    expect(parsed.ok && parsed.url).toBe(`https://github.com/${owner}/${repo}/issues/${number}`);
  });

  it.each(['', 'gco-wiki', '#12', 'gco-wiki#abc'])('rejects %s', (ref) => {
    expect(parseIssueRef({ ref, owner: 'galanov-and-co' }).ok).toBe(false);
  });
});

describe('citesIssue', () => {
  const subject = { owner: 'galanov-and-co', repo: 'gco-portfolio', number: 3 };

  it.each([
    'ranked below #7 — smaller blast radius',
    'less severe than galanov-and-co/gco-devkit#7',
    'below https://github.com/galanov-and-co/gco-devkit/issues/7',
  ])('accepts a rationale citing an issue: %s', (rationale) => {
    expect(citesIssue({ rationale })).toBe(true);
  });

  it.each(['this one feels important', 'P1 because it is a P1', '', 'issue 7 is worse'])(
    'rejects a rationale with no issue reference: %s',
    (rationale) => {
      expect(citesIssue({ rationale })).toBe(false);
    },
  );

  // A rationale naming only the item being groomed is not a comparison. Every spelling of
  // "itself" has to be caught, or the hole simply moves to whichever one is not.
  it.each([
    'more severe than #3',
    'ranked above gco-portfolio#3',
    'ranked above galanov-and-co/gco-portfolio#3',
    'see https://github.com/galanov-and-co/gco-portfolio/issues/3',
    'GCO-Portfolio#3 is the worst of them',
  ])('rejects a rationale whose only citation is the item itself: %s', (rationale) => {
    expect(citesIssue({ rationale, subject })).toBe(false);
  });

  it('accepts a rationale that cites itself alongside a real peer', () => {
    expect(citesIssue({ rationale: '#3 sits above #7 on blast radius', subject })).toBe(true);
  });

  it('treats the same number in another repository as a peer, not as itself', () => {
    expect(citesIssue({ rationale: 'below gco-devkit#3', subject })).toBe(true);
  });

  it('accepts a bare self-reference when no subject is supplied', () => {
    expect(citesIssue({ rationale: 'ranked against #3' })).toBe(true);
  });
});

describe('flagEnabled', () => {
  it.each([true, 'true', 'TRUE', ' true ', '1', 'yes'])('reads %s as on', (value) => {
    expect(flagEnabled(value)).toBe(true);
  });

  it.each([undefined, false, '', 'false', '0', 'no', 'banana'])('reads %s as off', (value) => {
    expect(flagEnabled(value)).toBe(false);
  });
});

describe('dedupeMatches', () => {
  const candidates = [
    { number: 3, title: 'The bootstrap never fetches', url: 'u3' },
    { number: 9, title: 'Renovate runner is misconfigured', url: 'u9' },
  ];

  it('flags a near-identical title', () => {
    expect(dedupeMatches({ title: 'the Bootstrap never Fetches!', candidates })).toHaveLength(1);
  });

  it('does not flag an unrelated title', () => {
    expect(dedupeMatches({ title: 'Add a licence allowlist entry', candidates })).toEqual([]);
  });

  it('returns nothing for an empty candidate list', () => {
    expect(dedupeMatches({ title: 'anything at all', candidates: [] })).toEqual([]);
  });
});

describe('renderCaptureBody', () => {
  it('keeps the supplied body and stamps provenance', () => {
    const body = renderCaptureBody({
      body: 'The fetch leg is never reached.',
      source: 'issues capture',
      capturedAt: '2026-08-14',
    });
    expect(body).toContain('The fetch leg is never reached.');
    expect(body).toContain('2026-08-14');
    expect(body).toContain('issues capture');
    expect(body).toContain('Priority and Effort are deliberately empty');
  });

  it('renders a placeholder rather than an empty body', () => {
    expect(renderCaptureBody({ body: '', source: 'issues capture', capturedAt: '2026-08-14' })).toMatch(
      /no description/i,
    );
  });

  it('does not claim Priority is empty on an incident capture', () => {
    const body = renderCaptureBody({
      body: 'main is red',
      source: 'issues capture',
      capturedAt: '2026-08-14',
      incidentPriority: 'P0',
    });
    expect(body).toContain('Priority was set to P0 at capture');
    expect(body).not.toContain('Priority and Effort are deliberately empty');
  });
});
