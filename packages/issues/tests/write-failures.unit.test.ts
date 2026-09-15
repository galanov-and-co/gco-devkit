// A refused write must say WHY. GitHub refuses a mutation with exit 1 and a reply that still
// parses — `data` with the field nulled, beside `errors` — so a verb that only reads the cause
// when no data came back prints "could not set Status" and drops the reason on the floor.
// Every write site is driven here with the realistic refusal shape, and must print GitHub's
// own message and `gh`'s exit status.

import { describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK } from '../src/gh.js';
import { issueNode, makeNode, refusalMessage, run, type Board } from './helpers.js';

const READY_AND_GROOMED = [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-14' } })];

/** GitHub's reason and `gh`'s exit status, both present in the output. */
function expectCause(text: string, subject: string): void {
  expect(text).toContain(`GitHub: ${refusalMessage(subject)}`);
  expect(text).toContain('`gh` exited 1.');
}

/** A read that could not run at all: `gh` exits 1 with a transport error and no reply. */
const BAD_GATEWAY = { code: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway' };

/** `gh`'s exit status and its stderr, both present in the output. */
function expectGhCause(text: string): void {
  expect(text).toContain('`gh` exited 1.');
  expect(text).toContain('HTTP 502: Bad Gateway');
}

describe('a read a write depends on prints its cause too', () => {
  it("log: the issue-id lookup, which fails soft", async () => {
    const { code, text } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'x'], {
      fail: (call) => (/issue\(number: 3\) \{ id \} \}/.test(call.query) ? BAD_GATEWAY : undefined),
    });
    expect(code).toBe(EXIT_OK);
    expect(text).toContain('WARNING');
    expectGhCause(text);
  });

  it('capture: the dedupe search, which blocks the create', async () => {
    const { code, text, calls } = await run(['capture', '--repo', 'gco-portfolio', '--title', 'A finding'], {
      fail: (call) => (call.query.includes('search(') ? BAD_GATEWAY : undefined),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('the duplicate search failed');
    expectGhCause(text);
    expect(calls.some((call) => call.query.startsWith('mutation'))).toBe(false);
  });
});

describe('every refused write prints its cause', () => {
  it('a field write (setField) — start', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-portfolio#3'], {
      item: READY_AND_GROOMED,
      refuseWrite: () => true,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could not set Status on PVTI_item3');
    expectCause(text, 'PVTI_item3');
  });

  it('a field write (setField) — ready --issue', async () => {
    const { code, text } = await run(['ready', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ fields: { Groomed: '2026-08-14' } })],
      refuseWrite: () => true,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expectCause(text, 'PVTI_item3');
  });

  const groom = ['set', '--issue', 'gco-portfolio#3', '--priority', 'P1', '--rationale', 'below #7'];

  it('the label removal (removeTriageLabel)', async () => {
    const { code, text } = await run(groom, { refuseMutation: ['removeLabelsFromLabelable'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could not remove the `needs-triage` label');
    expectCause(text, 'removeLabelsFromLabelable');
  });

  it('the rationale comment (postComment)', async () => {
    const { code, text } = await run(groom, { refuseMutation: ['addComment'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could not post the comment');
    expectCause(text, 'addComment');
  });

  it('the phase-boundary comment, which still fails soft', async () => {
    const { code, text } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'x'], {
      refuseMutation: ['addComment'],
    });
    expect(code).toBe(EXIT_OK);
    expect(text).toContain('WARNING');
    expectCause(text, 'addComment');
  });

  it('the close (reject)', async () => {
    const { code, text } = await run(['reject', '--issue', 'gco-portfolio#3', '--rationale', 'dead'], {
      refuseMutation: ['closeIssue'],
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('groomed but not closed');
    expectCause(text, 'closeIssue');
  });

  const capture = ['capture', '--repo', 'gco-portfolio', '--title', 'A finding'];

  it('the issue create (capture)', async () => {
    const { code, text } = await run(capture, { refuseMutation: ['createIssue'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('the issue was not created');
    expectCause(text, 'createIssue');
  });

  it('the project add (capture)', async () => {
    const { code, text } = await run(capture, { refuseMutation: ['addProjectV2ItemById'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could NOT be added to the project');
    expectCause(text, 'addProjectV2ItemById');
  });

  it('the Status seed (capture)', async () => {
    const { code, text } = await run(capture, { refuseWrite: () => true });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('is on the board but has no Status');
    expectCause(text, 'PVTI_new');
  });

  it('the project add (add)', async () => {
    const { code, text } = await run(['add', '--issue', 'gco-wiki#99'], { refuseMutation: ['addProjectV2ItemById'] });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('was not added to the project');
    expectCause(text, 'addProjectV2ItemById');
  });

  it('the sub-issue link (link)', async () => {
    const board: Board = { nodes: [issueNode('gco-portfolio', 79), issueNode('gco-portfolio', 81)], subIssue: null };
    const { code, text } = await run(['link', '--issue', 'gco-portfolio#79', '--parent', 'gco-portfolio#81'], board);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('was NOT hung under gco-portfolio#81');
    expectCause(text, 'addSubIssue');
  });

  it('a promotion batch (ready --all) names every refused alias, each with its own cause', async () => {
    const nodes = [1, 2, 3, 4].map((number) =>
      issueNode('gco-wiki', number, { id: `PVTI_${number}`, fields: { Groomed: '2026-08-01' } }),
    );
    const { code, text } = await run(['ready', '--all'], {
      nodes,
      refuseWrite: (write) => write.itemId === 'PVTI_2' || write.itemId === 'PVTI_4',
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(`gco-wiki#2 was not promoted: ${refusalMessage('PVTI_2')}`);
    expect(text).toContain(`gco-wiki#4 was not promoted: ${refusalMessage('PVTI_4')}`);
    expect(text).toContain('Promoted 2 of 4 item(s) before this failure.');
    expect(text).toContain('Stopped at gco-wiki#2, gco-wiki#4, which are unchanged; no later batch was sent.');
    expect(text).toContain('`gh` exited 1.');
  });

  it('a promotion batch whose very first write is refused still names the cause', async () => {
    const { code, text } = await run(['ready', '--all'], {
      nodes: [issueNode('gco-wiki', 1, { id: 'PVTI_1', fields: { Groomed: '2026-08-01' } })],
      refuseWrite: () => true,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Nothing was written');
    expect(text).toContain(`gco-wiki#1 was not promoted: ${refusalMessage('PVTI_1')}`);
  });
});
