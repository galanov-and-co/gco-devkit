import { describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { callsTo, fieldWrites, HUMAN_LABEL_ID, issueId, issueNode, makeNode, mutations, run, type Board } from './helpers.js';

describe('issues add', () => {
  it('adds an existing issue as a project item and seeds Status=Inbox', async () => {
    // Nothing on the board matches `gco-wiki#99`, so the verb finds no prior status and seeds one.
    const { code, calls, text } = await run(['add', '--issue', 'gco-wiki#99']);
    expect(code).toBe(EXIT_OK);
    const [added] = callsTo(calls, 'addProjectV2ItemById');
    expect(added?.query).toContain(`contentId: "${issueId('gco-wiki', 99)}"`);
    expect(added?.query).toContain('projectId: "PVT_project6"');
    expect(fieldWrites(calls)).toEqual([
      { alias: null, itemId: 'PVTI_new', fieldId: 'PVTSSF_status', optionId: 'opt_inbox', date: null, surface: 'project' },
    ]);
    expect(text).toContain('gco-wiki#99: added at Status=Inbox');
  });

  it('does not overwrite the Status of an issue already on the board', async () => {
    const { code, calls, text } = await run(['add', '--issue', 'gco-devkit#7']);
    expect(code).toBe(EXIT_OK);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('already on the board at Status=Ready');
  });

  it('refuses rather than seeding a status onto an archived item, and adds nothing', async () => {
    const { code, text, calls } = await run(['add', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ isArchived: true })],
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/ARCHIVED/);
    expect(mutations(calls)).toEqual([]);
  });

  it('refuses a ref naming a PULL REQUEST without putting it on the board first', async () => {
    const { code, text, calls } = await run(['add', '--issue', 'gco-portfolio#62'], {
      item: () => ({ code: 1, stdout: JSON.stringify({ data: { repository: { issue: null } } }) }),
      pullRequest: { number: 62 },
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/is a pull request, not an issue/);
    expect(mutations(calls)).toEqual([]);
  });

  it.each([
    ['an unresolvable repository', { repository: null }, /does not exist/],
    ['a number that is no issue at all', { repository: { issue: null } }, /has no issue #3/],
  ])('refuses %s before adding anything', async (_name, data, expected) => {
    const { code, text, calls } = await run(['add', '--issue', 'gco-portfolio#3'], {
      item: () => ({ code: 1, stdout: JSON.stringify({ data }) }),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(expected);
    expect(mutations(calls)).toEqual([]);
  });

  it('seeds Inbox on an item already on the board carrying no Status at all', async () => {
    // The state an auto-add workflow produces, which no view can see. Already boarded, so it
    // must NOT be added a second time.
    const { code, text, calls } = await run(['add', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ fields: { Status: undefined } })],
    });
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/no Status; seeded Inbox/);
    expect(callsTo(calls, 'addProjectV2ItemById')).toEqual([]);
    expect(fieldWrites(calls)[0]?.optionId).toBe('opt_inbox');
  });

  it('admits a CLOSED issue off the board at Status=Done, never Inbox', async () => {
    // An issue closed before it reached the board: Item closed has already fired, so nothing
    // else will ever move it off an Inbox seed (galanov-and-co/gco-portfolio#151).
    const { code, calls, lines } = await run(['add', '--issue', 'gco-wiki#99'], { closedIssues: ['gco-wiki#99'] });
    expect(code).toBe(EXIT_OK);
    expect(callsTo(calls, 'addProjectV2ItemById')).toHaveLength(1);
    expect(fieldWrites(calls)).toEqual([
      { alias: null, itemId: 'PVTI_new', fieldId: 'PVTSSF_status', optionId: 'opt_done', date: null, surface: 'project' },
    ]);
    expect(lines).toContain('gco-wiki#99: added at Status=Done — the issue is closed.');
  });

  it('seeds Done, not Inbox, on a CLOSED issue already on the board with no Status', async () => {
    const { code, calls, lines } = await run(['add', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ fields: { Status: undefined } })],
      closedIssues: ['gco-portfolio#3'],
    });
    expect(code).toBe(EXIT_OK);
    expect(callsTo(calls, 'addProjectV2ItemById')).toEqual([]);
    expect(fieldWrites(calls).map((write) => write.optionId)).toEqual(['opt_done']);
    expect(lines).toContain('gco-portfolio#3 was on the board with no Status; seeded Done — the issue is closed.');
  });

  it('labels an issue entering with neither origin label from-human, before adding it', async () => {
    const { code, calls, text } = await run(['add', '--issue', 'gco-wiki#99'], { issueLabels: ['needs-triage'] });
    expect(code).toBe(EXIT_OK);
    const [first] = mutations(calls);
    expect(first?.query).toContain(`addLabelsToLabelable(input: { labelableId: "${issueId('gco-wiki', 99)}", labelIds: ["${HUMAN_LABEL_ID}"] })`);
    expect(text).toContain('gco-wiki#99: labelled `from-human`.');
  });

  it('labels an issue on the board with no Status, which the web UI can produce', async () => {
    const { calls } = await run(['add', '--issue', 'gco-portfolio#3'], { item: [makeNode({ fields: { Status: undefined } })] });
    expect(callsTo(calls, 'addLabelsToLabelable')).toHaveLength(1);
  });

  it.each([['from-human'], ['from-agent']])('leaves an issue already labelled %s as it is', async (label) => {
    const { code, calls } = await run(['add', '--issue', 'gco-wiki#99'], { issueLabels: [label], missingLabels: ['from-human'] });
    expect(code).toBe(EXIT_OK);
    expect(callsTo(calls, 'addLabelsToLabelable')).toEqual([]);
  });

  it('fails loud, adding nothing, when the repository carries no from-human label', async () => {
    const { code, calls, text } = await run(['add', '--issue', 'gco-wiki#99'], { missingLabels: ['from-human'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('galanov-and-co/gco-wiki carries no `from-human` label');
    expect(mutations(calls)).toEqual([]);
  });

  it('adds nothing when the label write is refused, so a re-run starts over', async () => {
    const { code, calls } = await run(['add', '--issue', 'gco-wiki#99'], { refuseMutation: ['addLabelsToLabelable'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(callsTo(calls, 'addProjectV2ItemById')).toEqual([]);
  });

  it('fails loud rather than crashing when the add returns no item id', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], { addedItemId: null });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('gco-wiki#99');
    expect(text).toMatch(/item id/i);
  });

  it('fails loud when the add fails', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], {
      fail: (call) => (call.query.includes('addProjectV2ItemById(') ? { code: 1, stderr: 'HTTP 404' } : undefined),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('gco-wiki#99');
    expect(text).toContain('HTTP 404');
  });
});

describe('issues link', () => {
  const PORTFOLIO = { nameWithOwner: 'galanov-and-co/gco-portfolio' };
  const BOTH_BOARDED = [issueNode('gco-portfolio', 79), issueNode('gco-portfolio', 81)];
  const link = ['link', '--issue', 'gco-portfolio#79', '--parent', 'gco-portfolio#81'];
  const boarded = (board: Board = {}): Board => ({ nodes: BOTH_BOARDED, ...board });

  it('hangs an unparented child under the parent, in one read and one write', async () => {
    const { code, text, calls } = await run(link, boarded());
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/gco-portfolio#79 is now a sub-issue of gco-portfolio#81/);
    const [mutation] = callsTo(calls, 'addSubIssue');
    expect(mutation?.query).toContain(`issueId: "${issueId('gco-portfolio', 81)}"`);
    expect(mutation?.query).toContain('subIssueUrl: "https://github.com/galanov-and-co/gco-portfolio/issues/79"');
    // Both ends were already on the board: nothing is added a second time, and membership
    // cost no read of its own.
    expect(callsTo(calls, 'addProjectV2ItemById')).toEqual([]);
    expect(calls).toHaveLength(2);
  });

  it('reports an existing link and mutates nothing, so a re-run is free', async () => {
    const { code, text, calls } = await run(link, boarded({ childParent: { number: 81, repository: PORTFOLIO } }));
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/already a sub-issue of gco-portfolio#81. Nothing was changed/);
    expect(mutations(calls)).toEqual([]);
  });

  it('refuses a child that already hangs under a DIFFERENT parent, naming both', async () => {
    const { code, text, calls } = await run(link, boarded({ childParent: { number: 62, repository: PORTFOLIO } }));
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('galanov-and-co/gco-portfolio#62');
    expect(text).toContain('galanov-and-co/gco-portfolio#81');
    expect(text).not.toContain('replaceParent');
    expect(mutations(calls)).toEqual([]);
  });

  it('refuses an issue named on both sides, before any call is made', async () => {
    const { code, text, calls } = await run(['link', '--issue', 'gco-portfolio#81', '--parent', 'gco-portfolio#81'], boarded());
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/cannot be its own parent/);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['the parent', [issueNode('gco-portfolio', 79)], 'gco-portfolio#81'],
    ['the child', [issueNode('gco-portfolio', 81)], 'gco-portfolio#79'],
  ])('adds %s at Inbox when it is off the board, and says it is ungroomed', async (_which, nodes, absent) => {
    const { code, text, calls } = await run(link, boarded({ nodes }));
    expect(code).toBe(EXIT_OK);
    expect(text).toContain(`${absent}: added at Status=Inbox`);
    expect(text).toMatch(/ungroomed until Groomed is stamped/);
    expect(callsTo(calls, 'addLabelsToLabelable')).toEqual([]);
    expect(callsTo(calls, 'addProjectV2ItemById')).toHaveLength(1);
    expect(callsTo(calls, 'addSubIssue')).toHaveLength(1);
  });

  it('adds a CLOSED end at Done and an open end at Inbox', async () => {
    const { code, calls, lines } = await run(link, { nodes: [], closedIssues: ['gco-portfolio#79'] });
    expect(code).toBe(EXIT_OK);
    expect(fieldWrites(calls).map((write) => write.optionId)).toEqual(['opt_done', 'opt_inbox']);
    expect(lines).toContain('gco-portfolio#79: added at Status=Done — the issue is closed.');
    expect(lines).toContain('gco-portfolio#81: added at Status=Inbox. It is ungroomed until Groomed is stamped.');
  });

  it('decides an archived end before writing anything for the other', async () => {
    // The child is off the board and would be added; the parent is archived and refuses.
    // Every refusal is decided before any write, so the child is not added.
    const { code, text, calls } = await run(
      link,
      boarded({ nodes: [issueNode('gco-portfolio', 81, { isArchived: true })] }),
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/ARCHIVED/);
    expect(mutations(calls)).toEqual([]);
  });

  it('fails loud and echoes the item text when the mutation is refused', async () => {
    const { code, text } = await run(link, boarded({ subIssue: null }));
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toMatch(/was NOT hung under gco-portfolio#81/);
    expect(text).toContain('child: galanov-and-co/gco-portfolio#79');
    expect(text).toContain('parent: galanov-and-co/gco-portfolio#81');
  });

  it.each([
    ['--issue', { childIssue: null }, 'gco-portfolio#79'],
    ['--parent', { parentIssue: null }, 'gco-portfolio#81'],
  ] as const)('refuses a %s ref that resolves to no readable issue', async (role, board, ref) => {
    const { code, text, calls } = await run(link, boarded(board));
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain(`${role} ${ref} is not an issue this token can read`);
    expect(mutations(calls)).toEqual([]);
  });

  it('registers VERB_FLAGS alongside VERBS, so a flag guard exists to run', async () => {
    const { code, text } = await run([...link, '--replace-parent']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('--replace-parent');
  });
});
