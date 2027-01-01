import { describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { AGENT_LABEL_ID, callsTo, fieldWrites, HUMAN_LABEL_ID, run, TRIAGE_LABEL_ID, type Board } from './helpers.js';

const argv = [
  'capture',
  '--repo',
  'gco-portfolio',
  '--title',
  'Coverage gate is declared but never collected',
  '--body',
  'The runner is green at 0%.',
];

const HIT: Board = {
  search: [
    {
      number: 3,
      title: 'Coverage gate is declared but never collected',
      url: 'https://github.com/galanov-and-co/gco-portfolio/issues/3',
    },
  ],
};

describe('issues capture', () => {
  it('creates the issue and the project item at Status=Inbox in one command', async () => {
    const { code, calls, text } = await run(argv);
    expect(code).toBe(EXIT_OK);

    const [create] = callsTo(calls, 'createIssue');
    expect(create?.query).toContain(`labelIds: ["${TRIAGE_LABEL_ID}", "${AGENT_LABEL_ID}"]`);
    expect(create?.query).toContain('issueTypeId: "IT_task"');
    expect(create?.variables['title']).toBe('Coverage gate is declared but never collected');
    expect(create?.variables['body']).toContain('The runner is green at 0%.');

    expect(callsTo(calls, 'addProjectV2ItemById')).toHaveLength(1);
    expect(fieldWrites(calls)).toEqual([
      { alias: null, itemId: 'PVTI_new', fieldId: 'PVTSSF_status', optionId: 'opt_inbox', date: null, surface: 'project' },
    ]);
    expect(text).toContain('issues/42');
  });

  it('leaves Priority and Effort empty', async () => {
    const { calls } = await run(argv);
    const fields = fieldWrites(calls).map((write) => write.fieldId);
    expect(fields).toEqual(['PVTSSF_status']);
  });

  it('dedupes through one advanced search, the title quoted as one phrase in a variable', async () => {
    // The query `gh search issues <title> --owner … --state open` built (captured with
    // GH_DEBUG, 2026-09-15): `( "<title>" ) state:open type:issue user:<owner>`, sent to the
    // ADVANCED search. Unquoted, every word of the title was a separate term.
    const { calls } = await run(argv);
    const [search] = callsTo(calls, 'search');
    expect(search?.pool).toBe('search');
    expect(search?.variables['q']).toBe(
      '( "Coverage gate is declared but never collected" ) state:open type:issue user:galanov-and-co',
    );
    expect(search?.query).toContain('search(type: ISSUE_ADVANCED, query: $q');
    expect(search?.query).not.toContain('Coverage gate');
  });

  it.each([
    ['a qualifier', 'Flaky is:closed repo:x/y detector', '( "Flaky is:closed repo:x/y detector" )'],
    ['an embedded quote', 'The "green main" run lies', '( "The \\"green main\\" run lies" )'],
    ['a backslash', 'C:\\temp is not cleaned', '( "C:\\\\temp is not cleaned" )'],
    ['a closing parenthesis', 'Stop) the ( sweep', '( "Stop) the ( sweep" )'],
  ])('keeps a title carrying %s inside the phrase, where it cannot act as syntax', async (_name, title, phrase) => {
    const { calls } = await run(['capture', '--repo', 'gco-portfolio', '--title', title]);
    const q = callsTo(calls, 'search')[0]?.variables['q'] ?? '';
    expect(q).toBe(`${phrase} state:open type:issue user:galanov-and-co`);
    // The scoping qualifiers are OUTSIDE the one quoted phrase, and nothing from the title is.
    expect(q.slice(q.lastIndexOf(' ) ') + 3)).toBe('state:open type:issue user:galanov-and-co');
  });

  it('aborts on a dedupe hit and names the match', async () => {
    const { code, text, calls } = await run(argv, HIT);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('issues/3');
    expect(text).toContain('--force');
    expect(callsTo(calls, 'createIssue')).toEqual([]);
  });

  // The refusal above says "re-run with --force", and all three of these are what that
  // instruction gets typed as.
  it.each([[['--force']], [['--force=true']], [['--force', 'true']]])('creates anyway with %s', async (force) => {
    const { code, calls } = await run([...argv, ...force], HIT);
    expect(code).toBe(EXIT_OK);
    expect(callsTo(calls, 'createIssue')).toHaveLength(1);
  });

  it('still refuses on a dedupe hit when --force is switched off explicitly', async () => {
    const { code, calls } = await run([...argv, '--force=false'], HIT);
    expect(code).toBe(EXIT_REFUSED);
    expect(callsTo(calls, 'createIssue')).toEqual([]);
  });

  it('refuses a title that is missing, and an issue type outside the org set', async () => {
    const noTitle = await run(['capture', '--repo', 'gco-wiki']);
    expect(noTitle.code).toBe(EXIT_REFUSED);
    expect(noTitle.text).toContain('--title');

    const badType = await run([...argv, '--type', 'Chore']);
    expect(badType.code).toBe(EXIT_REFUSED);
    expect(badType.text).toContain('Chore');
    expect(badType.calls).toEqual([]);
  });

  it('fails loud rather than crashing when the add returns no item id', async () => {
    const { code, text } = await run(argv, { addedItemId: null });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Coverage gate is declared but never collected');
    expect(text).toMatch(/item id/i);
  });

  it('fails loud and echoes the item text when the create fails', async () => {
    const { code, text } = await run(argv, {
      fail: (call) => (call.query.includes('createIssue(') ? { code: 1, stderr: 'gh: HTTP 401' } : undefined),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Coverage gate is declared but never collected');
    expect(text).toContain('The runner is green at 0%.');
    expect(text).toContain('HTTP 401');
  });

  it('fails loud, creating nothing, when the repository does not resolve', async () => {
    const { code, text, calls } = await run(argv, { repository: null });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('galanov-and-co/gco-portfolio does not exist');
    expect(callsTo(calls, 'createIssue')).toEqual([]);
  });

  it('fails loud, creating nothing, when the repository carries no needs-triage label', async () => {
    const { code, text, calls } = await run(argv, { triageLabel: false });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('carries no `needs-triage` label');
    expect(callsTo(calls, 'createIssue')).toEqual([]);
  });

  it.each([[['--from-human']], [['--from-human=true']]])('labels the issue from-human, not from-agent, with %s', async (flag) => {
    const { code, text, calls } = await run([...argv, ...flag]);
    expect(code).toBe(EXIT_OK);
    expect(callsTo(calls, 'createIssue')[0]?.query).toContain(`labelIds: ["${TRIAGE_LABEL_ID}", "${HUMAN_LABEL_ID}"]`);
    expect(text).toContain('needs-triage, from-human,');
  });

  it.each([
    ['from-agent', []],
    ['from-human', ['--from-human']],
  ])('fails loud, creating nothing, when the repository carries no %s label', async (label, flag) => {
    const { code, text, calls } = await run([...argv, ...flag], { missingLabels: [label] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(`carries no \`${label}\` label`);
    expect(callsTo(calls, 'createIssue')).toEqual([]);
  });

  it('resolves the issue type the capture names', async () => {
    const { calls } = await run([...argv, '--type', 'Bug']);
    expect(callsTo(calls, 'createIssue')[0]?.query).toContain('issueTypeId: "IT_bug"');
  });

  describe('--priority <band> --incident', () => {
    it('sets the band at capture when --incident states this is one', async () => {
      const { code, calls, text } = await run([...argv, '--priority', 'P0', '--incident']);
      expect(code).toBe(EXIT_OK);
      // The Status is the BOARD's; the incident band is the ISSUE's.
      expect(fieldWrites(calls).map((write) => [write.surface, write.fieldId, write.optionId])).toEqual([
        ['project', 'PVTSSF_status', 'opt_inbox'],
        ['issue', 'IFSS_priority_org', 'ifo_p0'],
      ]);
      expect(callsTo(calls, 'createIssue')[0]?.variables['body']).toContain('Priority was set to P0 at capture');
      expect(text).toContain('Priority=P0 (incident)');
      expect(text).toMatch(/still ungroomed/);
    });

    it('refuses --priority without --incident, before any call is made', async () => {
      const { code, text, calls } = await run([...argv, '--priority', 'P0']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('capture never sets a Priority');
      expect(text).toContain('--incident');
      expect(calls).toEqual([]);
    });

    it('refuses --incident on its own, which names no band', async () => {
      const { code, text, calls } = await run([...argv, '--incident']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('does nothing on its own');
      expect(calls).toEqual([]);
    });

    it('refuses --incident=false as not an incident', async () => {
      const { code, calls } = await run([...argv, '--priority', 'P1', '--incident=false']);
      expect(code).toBe(EXIT_REFUSED);
      expect(calls).toEqual([]);
    });

    it('refuses a band outside the vocabulary', async () => {
      const { code, text, calls } = await run([...argv, '--priority', 'P9', '--incident']);
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('Valid: P0 (p0), P1 (p1), P2 (p2), P3 (p3)');
      expect(calls).toEqual([]);
    });

    it('fails loud, saying the item is at Inbox, when the band write fails', async () => {
      const { code, text } = await run([...argv, '--priority', 'P0', '--incident'], {
        refuseWrite: (write) => write.fieldId === 'IFSS_priority_org',
      });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(text).toContain('is on the board at Inbox, but its incident Priority was not set');
    });
  });
});
