import { describe, expect, it } from 'vitest';

import type { IssueFieldValueNode } from '../src/board.js';
import { EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { BOARD_NODES, callsTo, fieldWrites, issueId, makeNode, mutations, run } from './helpers.js';

describe('issues start', () => {
  const withItem = (fields: Record<string, string>) => ({ item: [makeNode({ fields })] });

  it('refuses an unstamped issue and names grooming as the next action', async () => {
    const { code, text, calls } = await run(['start', '--issue', 'gco-portfolio#3'], withItem({ status: 'Ready' }));
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/groom/i);
    expect(text).toContain('pnpm issues:set');
    expect(text).toContain('--priority');
    expect(mutations(calls)).toEqual([]);
  });

  it('refuses a stamped issue that is not Ready', async () => {
    const { code, text } = await run(
      ['start', '--issue', 'gco-portfolio#3'],
      withItem({ status: 'Inbox', groomed: '2026-08-01' }),
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('Ready');
  });

  it('sets Status=In Progress on a groomed, Ready issue', async () => {
    const { code, calls, text } = await run(
      ['start', '--issue', 'gco-portfolio#3'],
      withItem({ Status: 'Ready', Groomed: '2026-08-14' }),
    );
    expect(code).toBe(EXIT_OK);
    // Hand the raw GraphQL shape to `readItemField` and it reads `undefined` for every field,
    // so this run would refuse "has not been groomed" with no crash — the silent failure.
    expect(text).not.toMatch(/has not been groomed/);
    expect(fieldWrites(calls)).toEqual([
      { alias: null, itemId: 'PVTI_item3', fieldId: 'PVTSSF_status', optionId: 'opt_progress', date: null, surface: 'project' },
    ]);
  });

  /** A Ready `gco-portfolio#3` whose Groomed issue field is stored with `value`, `null` included. */
  const withGroomed = (value: string | null) => {
    const node = makeNode({ fields: { Status: 'Ready' } });
    // The API can answer a date value with `null`; the node type does not admit it.
    const groomed = { __typename: 'IssueFieldDateValue', value, field: { name: 'Groomed' } } as IssueFieldValueNode;
    node.content!.issueFieldValues = { nodes: [groomed] };
    return { item: [node] };
  };

  it('refuses a Groomed value of null as not groomed', async () => {
    const { code, text, calls } = await run(['start', '--issue', 'gco-portfolio#3'], withGroomed(null));
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/has not been groomed/);
    expect(mutations(calls)).toEqual([]);
  });

  it('refuses an empty Groomed value as not groomed', async () => {
    const { code, text, calls } = await run(['start', '--issue', 'gco-portfolio#3'], withGroomed(''));
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/has not been groomed/);
    expect(mutations(calls)).toEqual([]);
  });

  it('starts an issue whose Groomed issue field holds a date', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-portfolio#3'], withGroomed('2026-08-14'));
    expect(code).toBe(EXIT_OK);
    expect(text).not.toMatch(/has not been groomed/);
  });

  it('findItem matches a board item by owner/repo, so the verb resolves it', async () => {
    const { code, text, calls } = await run(['set', '--issue', 'gco-devkit#7', '--effort', 'M'], {
      item: [BOARD_NODES[1] ?? makeNode()],
    });
    expect(code).toBe(EXIT_OK);
    expect(text).not.toMatch(/not an item in project/);
    // `set --effort` writes the ISSUE since plan step 4.3, so the write is addressed to the
    // issue id the same board item resolved.
    expect(fieldWrites(calls)[0]?.itemId).toBe(issueId('gco-devkit', 7));
  });

  it('refuses an item whose repository does not match the ref, however it is numbered', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-wiki#3'], { item: [makeNode()] });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/not an item in project/);
  });

  it('ignores the same issue’s item on a different project', async () => {
    const { code, text } = await run(['start', '--issue', 'gco-portfolio#3'], {
      item: [makeNode({ projectNumber: 9, fields: { Status: 'Ready', Groomed: '2026-08-14' } })],
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/not an item in project galanov-and-co\/6/);
  });
});

describe('issues log', () => {
  it('appends a phase-boundary comment, the message sent as a variable', async () => {
    const { code, calls } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'Phase 3/6 — Implemented']);
    expect(code).toBe(EXIT_OK);
    const [comment] = callsTo(calls, 'addComment');
    expect(comment?.query).toContain(`subjectId: "${issueId('gco-portfolio', 3)}"`);
    expect(comment?.variables['body']).toBe('Phase 3/6 — Implemented');
    expect(comment?.query).not.toContain('Phase 3/6');
  });

  it('FAILS SOFT — warns and exits zero when gh cannot reach the network', async () => {
    const { code, text } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'Phase 3/6 — Implemented'], {
      fail: () => ({ code: 1, stderr: 'dial tcp: no route to host' }),
    });
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/warn/i);
    expect(text).toContain('Phase 3/6');
  });

  it('fails soft when the comment itself is refused', async () => {
    const { code, text } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'x'], {
      fail: (call) => (call.query.includes('addComment(') ? { code: 1, stderr: 'HTTP 403' } : undefined),
    });
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/WARNING/);
  });

  it('fails soft even when gh is not installed at all', async () => {
    const { code } = await run(['log', '--issue', 'gco-portfolio#3', '--message', 'x'], {
      fail: () => ({ code: 127, spawnError: 'ENOENT', stderr: 'ENOENT' }),
    });
    expect(code).toBe(EXIT_OK);
  });

  it('still refuses a malformed invocation — fail-soft covers the network, not the args', async () => {
    const { code } = await run(['log', '--issue', 'gco-portfolio#3']);
    expect(code).toBe(EXIT_REFUSED);
  });
});
