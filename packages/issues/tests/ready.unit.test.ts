import { describe, expect, it } from 'vitest';

import type { ItemNode } from '../src/board.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
import { canonicalOrder } from '../src/query.js';
import { loadSchema } from '../src/schema/load.js';
import { mutatedSchema, rawStatus } from './schema-fixtures.js';
import { PROMOTION_BATCH_SIZE, READY_ALL_DEFAULT_LIMIT } from '../src/verbs/ready.js';
import { normaliseProjectItem } from '../src/board.js';
import {
  fieldWrites,
  issueNode,
  makeNode,
  mutations,
  run,
  scanIssueSelection,
  scanPage,
  type Board,
} from './helpers.js';

const withItems = (items: ItemNode[]): Board => ({ nodes: items, item: items.slice(0, 1) });

/** The item ids a run promoted, in the order it sent them. */
function promoted(calls: Parameters<typeof fieldWrites>[0]): string[] {
  return fieldWrites(calls)
    .filter((write) => write.optionId === 'opt_ready')
    .map((write) => write.itemId);
}

describe('issues ready --issue', () => {
  it('refuses neither --issue nor --all', async () => {
    const { code, text } = await run(['ready']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('--all');
  });

  it('refuses both --issue and --all together', async () => {
    const { code, text } = await run(['ready', '--issue', 'gco-portfolio#3', '--all']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('exactly one');
  });

  it('refuses --limit without --all', async () => {
    const { code, text, calls } = await run(['ready', '--issue', 'gco-portfolio#3', '--limit', '5']);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('--limit applies to --all only');
    expect(calls).toEqual([]);
  });

  it('refuses an ungroomed issue and names grooming as the next action', async () => {
    const { code, text, calls } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status: 'Inbox' } })]),
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(/groom/i);
    expect(text).toContain('pnpm issues:set');
    expect(mutations(calls)).toEqual([]);
  });

  it.each([['In Progress'], ['Done']])('refuses an item already past Ready (%s)', async (status) => {
    const { code, text, calls } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status, groomed: '2026-08-14' } })]),
    );
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('past Ready');
    expect(mutations(calls)).toEqual([]);
  });

  describe('reads post-promotion from the schema, never from a list of names', () => {
    // The role moves off `In Progress` and `Done` onto `Blocked`, and the two former carriers
    // are renamed. A verb holding the names — or the old carriers — decides every case below
    // the other way.
    const moved = mutatedSchema((raw) => {
      for (const option of rawStatus(raw).options) {
        const roles = ((option['roles'] as string[] | undefined) ?? []).filter((role) => role !== 'post-promotion');
        if (option['key'] === 'blocked') roles.push('post-promotion');
        option['roles'] = roles;
        if (option['key'] === 'in-progress') option['name'] = 'Doing';
        if (option['key'] === 'done') option['name'] = 'Shipped';
      }
    });

    it('refuses an item at the option that now carries the role', async () => {
      const { code, text, calls } = await run(
        ['ready', '--issue', 'gco-portfolio#3'],
        withItems([makeNode({ fields: { status: 'Blocked', groomed: '2026-08-14' } })]),
        { schema: moved },
      );
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('is `Blocked`, which is already past Ready');
      expect(mutations(calls)).toEqual([]);
    });

    it.each([['Doing'], ['Shipped']])('promotes an item at %s, a renamed option that no longer carries it', async (status) => {
      const { code, calls } = await run(
        ['ready', '--issue', 'gco-portfolio#3'],
        withItems([makeNode({ fields: { status, groomed: '2026-08-14' } })]),
        { schema: moved },
      );
      expect(code).toBe(EXIT_OK);
      expect(promoted(calls)).toEqual(['PVTI_item3']);
    });
  });

  it('is a no-op on an item that is already Ready', async () => {
    const { code, text, calls } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status: 'Ready', groomed: '2026-08-14' } })]),
    );
    expect(code).toBe(EXIT_OK);
    expect(text).toContain('already Ready');
    expect(mutations(calls)).toEqual([]);
  });

  it.each([['Inbox'], ['Blocked'], ['Watch']])('promotes a groomed item from %s', async (status) => {
    const { code, calls } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status, groomed: '2026-08-14' } })]),
    );
    expect(code).toBe(EXIT_OK);
    expect(fieldWrites(calls)).toEqual([
      {
        alias: null,
        surface: 'project',
        itemId: 'PVTI_item3',
        fieldId: 'PVTSSF_status',
        optionId: 'opt_ready',
        date: null,
      },
    ]);
  });

  it('says out loud that promoting a Blocked item did not clear the blocker', async () => {
    const { code, text } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status: 'Blocked', groomed: '2026-08-14' } })]),
    );
    expect(code).toBe(EXIT_OK);
    expect(text).toMatch(/did NOT clear the blocker/);
  });

  it.each([['Inbox'], ['Watch']])('says nothing about blockers promoting from %s', async (status) => {
    const { text } = await run(
      ['ready', '--issue', 'gco-portfolio#3'],
      withItems([makeNode({ fields: { status, groomed: '2026-08-14' } })]),
    );
    expect(text).not.toMatch(/blocker/i);
  });
});

describe('issues ready --all', () => {
  it('promotes every groomed Inbox item and leaves ungroomed ones alone', async () => {
    const { code, text, calls } = await run(
      ['ready', '--all'],
      withItems([
        makeNode({ id: 'PVTI_a', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
        makeNode({ id: 'PVTI_b', fields: { status: 'Inbox' } }),
        makeNode({ id: 'PVTI_c', fields: { status: 'Inbox', groomed: '2026-08-01' } }),
      ]),
    );
    expect(code).toBe(EXIT_OK);
    expect(promoted(calls)).toEqual(['PVTI_a', 'PVTI_c']);
    expect(text).toContain('Promoted 2 item(s); left 1 ungroomed item(s) at Inbox.');
  });

  it('--all=true promotes exactly as a bare --all does', async () => {
    const { code, calls } = await run(
      ['ready', '--all=true'],
      withItems([makeNode({ id: 'PVTI_a', fields: { status: 'Inbox', groomed: '2026-08-14' } })]),
    );
    expect(code).toBe(EXIT_OK);
    expect(promoted(calls)).toEqual(['PVTI_a']);
  });

  it('says how many landed when it fails part-way, and does not claim nothing was written', async () => {
    const { code, text } = await run(
      ['ready', '--all'],
      {
        ...withItems([
          makeNode({ id: 'PVTI_a', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
          makeNode({ id: 'PVTI_b', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
          makeNode({ id: 'PVTI_c', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
        ]),
        refuseWrite: (write) => write.itemId !== 'PVTI_a',
      },
    );
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Promoted 1 of 3 item(s) before this failure.');
    expect(text).toMatch(/Re-run `pnpm issues:ready --all`/);
    expect(text).not.toContain('Nothing was written');
  });

  it('still reports nothing-written when the very first promotion fails', async () => {
    const { code, text } = await run(['ready', '--all'], {
      ...withItems([
        makeNode({ id: 'PVTI_a', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
        makeNode({ id: 'PVTI_b', fields: { status: 'Inbox', groomed: '2026-08-14' } }),
      ]),
      refuseWrite: () => true,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Nothing was written');
  });

  it('never touches an item outside Inbox, however it is groomed', async () => {
    const { code, calls, text } = await run(
      ['ready', '--all'],
      withItems([
        makeNode({ id: 'PVTI_w', fields: { status: 'Watch', groomed: '2026-08-14' } }),
        makeNode({ id: 'PVTI_b', fields: { status: 'Blocked', groomed: '2026-08-14' } }),
        makeNode({ id: 'PVTI_r', fields: { status: 'Ready', groomed: '2026-08-14' } }),
      ]),
    );
    expect(code).toBe(EXIT_OK);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('no groomed item is sitting at Inbox');
  });

  it('prints a real label on every promotion and on the stopped-at line', async () => {
    const { code, text, calls } = await run(['ready', '--all'], {
      scan: [
        makeNode({ id: 'PVTI_a', fields: { Groomed: '2026-08-14' } }),
        makeNode({
          id: 'PVTI_b',
          fields: { Groomed: '2026-08-14' },
          content: {
            number: 7,
            url: 'https://github.com/galanov-and-co/gco-devkit/issues/7',
            repository: { nameWithOwner: 'galanov-and-co/gco-devkit' },
          },
        }),
      ],
      refuseWrite: (write) => write.itemId === 'PVTI_b',
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('gco-portfolio#3: Status = Ready');
    expect(text).toContain('Stopped at gco-devkit#7');
    expect(text).not.toContain('undefined');
    const selected = scanIssueSelection(calls);
    expect(selected).toContain('number');
    expect(selected).toContain('repository { nameWithOwner }');
    // The grooming gate reads `Groomed`, which has lived on the ISSUE since plan step 4.3 —
    // so the scan must ask the issue for it IN THE SAME REQUEST. Asserted on the selection
    // itself and not only on the outcome: without it every item reads as ungroomed and
    // `ready --all` promotes nothing, quietly, which is a pass on any count-based assertion.
    expect(selected).toContain('issueFieldValues(first:');
    expect(selected).toContain('... on IssueFieldSingleSelectValue');
    expect(selected).toContain('... on IssueFieldDateValue');
    // And it is asked for on the Issue ALONE: `PullRequest` carries no such connection, so a
    // shared selection would make every scan a GraphQL validation error.
    const scan = calls.find((call) => call.query.includes('items(first:'));
    const pullRequestSide = /\.\.\. on PullRequest \{ (.*?) \}/.exec(scan?.query ?? '')?.[1] ?? '';
    expect(pullRequestSide).not.toContain('issueFieldValues');
  });

  describe('--limit and the canonical order', () => {
    // Deliberately out of order on every key the sort reads.
    const board = [
      issueNode('gco-wiki', 50, { id: 'P2_old', fields: { Groomed: '2026-08-01', Priority: 'P2' }, updatedAt: { Status: '2026-07-01T00:00:00Z' } }),
      issueNode('gco-wiki', 40, { id: 'NOBAND', fields: { Groomed: '2026-08-01' }, updatedAt: { Status: '2026-06-01T00:00:00Z' } }),
      issueNode('gco-wiki', 30, { id: 'P0_new', fields: { Groomed: '2026-08-01', Priority: 'P0' }, updatedAt: { Status: '2026-08-10T00:00:00Z' } }),
      issueNode('gco-wiki', 20, { id: 'P0_old', fields: { Groomed: '2026-08-01', Priority: 'P0' }, updatedAt: { Status: '2026-08-01T00:00:00Z' } }),
      issueNode('gco-wiki', 12, { id: 'P1_tie_12', fields: { Groomed: '2026-08-01', Priority: 'P1' }, updatedAt: { Status: '2026-08-05T00:00:00Z' } }),
      issueNode('gco-devkit', 11, { id: 'P1_tie_11_devkit', fields: { Groomed: '2026-08-01', Priority: 'P1' }, updatedAt: { Status: '2026-08-05T00:00:00Z' } }),
      issueNode('gco-agent', 11, { id: 'P1_tie_11_agent', fields: { Groomed: '2026-08-01', Priority: 'P1' }, updatedAt: { Status: '2026-08-05T00:00:00Z' } }),
      issueNode('gco-wiki', 9, { id: 'P1_unknown_since', fields: { Groomed: '2026-08-01', Priority: 'P1' } }),
      issueNode('gco-wiki', 8, { id: 'UNGROOMED', fields: { Priority: 'P0' }, updatedAt: { Status: '2026-01-01T00:00:00Z' } }),
    ];
    const ORDER = [
      'P0_old',
      'P0_new',
      'P1_tie_11_agent',
      'P1_tie_11_devkit',
      'P1_tie_12',
      'P1_unknown_since',
      'P2_old',
      'NOBAND',
    ];

    it('orders by band, then longest at status, then number, then repository', () => {
      const ordered = canonicalOrder(loadSchema(), board.map((node) => normaliseProjectItem(node)).filter((item) => item['Groomed']));
      expect(ordered.map((item) => item.id)).toEqual(ORDER);
    });

    it('promotes the first N in canonical order and reports the remainder', async () => {
      const { code, calls, text } = await run(['ready', '--all', '--limit', '3'], { nodes: board });
      expect(code).toBe(EXIT_OK);
      expect(promoted(calls)).toEqual(ORDER.slice(0, 3));
      expect(text).toContain('Promoted 3 item(s); left 1 ungroomed item(s) at Inbox.');
      expect(text).toContain(
        'Left 5 groomed item(s) at Inbox beyond --limit 3; next up is gco-devkit#11. Re-run to promote the next batch.',
      );
    });

    it('reports no remainder when the limit covers the queue', async () => {
      const { calls, text } = await run(['ready', '--all', '--limit', '50'], { nodes: board });
      expect(promoted(calls)).toEqual(ORDER);
      expect(text).not.toContain('beyond --limit');
    });

    it(`defaults to ${READY_ALL_DEFAULT_LIMIT}`, async () => {
      const many = Array.from({ length: 25 }, (_, index) =>
        issueNode('gco-wiki', index + 1, { id: `I${index}`, fields: { Groomed: '2026-08-01' } }),
      );
      const { calls, text } = await run(['ready', '--all'], { nodes: many });
      expect(promoted(calls)).toHaveLength(20);
      expect(text).toContain('Left 5 groomed item(s) at Inbox beyond --limit 20');
    });

    it.each([['0'], ['-1'], ['two'], ['1.5']])('refuses --limit %s before any call', async (limit) => {
      const { code, text, calls } = await run(['ready', '--all', `--limit=${limit}`], { nodes: board });
      expect(code).toBe(EXIT_REFUSED);
      expect(text).toContain('--limit must be a positive whole number');
      expect(calls).toEqual([]);
    });
  });

  describe('aliased batching', () => {
    function groomedBoard(count: number): ItemNode[] {
      return Array.from({ length: count }, (_, index) =>
        issueNode('gco-wiki', index + 1, { id: `PVTI_${index}`, fields: { Groomed: '2026-08-01' } }),
      );
    }

    it(`sends 120 promotions as 3 requests of at most ${PROMOTION_BATCH_SIZE}`, async () => {
      const nodes = groomedBoard(120);
      const { code, calls } = await run(['ready', '--all', '--limit', '120'], {
        scan: (call) =>
          call.query.includes('after:') ? scanPage(nodes.slice(100)) : scanPage(nodes.slice(0, 100), 'CUR1'),
      });
      expect(code).toBe(EXIT_OK);
      const requests = mutations(calls);
      expect(requests).toHaveLength(3);
      expect(requests.map((request) => request.query.match(/updateProjectV2ItemFieldValue\(/g)?.length)).toEqual([
        50, 50, 20,
      ]);
      expect(requests[0]?.query).toContain('o0: updateProjectV2ItemFieldValue(');
      expect(requests[0]?.query).toContain('o49: updateProjectV2ItemFieldValue(');
      expect(requests[0]?.query).not.toContain('o50:');
      expect(promoted(calls)).toHaveLength(120);
    });

    it('sends no later batch once one fails', async () => {
      const nodes = groomedBoard(120);
      const { code, calls, text } = await run(['ready', '--all', '--limit', '120'], {
        scan: (call) =>
          call.query.includes('after:') ? scanPage(nodes.slice(100)) : scanPage(nodes.slice(0, 100), 'CUR1'),
        refuseWrite: (write) => write.itemId === 'PVTI_60',
      });
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(mutations(calls)).toHaveLength(2);
      expect(text).toContain('Stopped at gco-wiki#61, which is unchanged; no later batch was sent.');
    });
  });
});

describe('the paginated board scan', () => {
  function withPages(pages: ItemNode[][]): Board {
    let served = 0;
    return {
      scan: () => {
        const page = pages[served] ?? [];
        served += 1;
        return scanPage(page, served < pages.length ? `CUR${served}` : null);
      },
    };
  }

  it('follows the cursor across pages and promotes items from all of them', async () => {
    const { code, calls, text } = await run(
      ['ready', '--all'],
      withPages([
        [makeNode({ id: 'PVTI_a', fields: { Groomed: '2026-08-14' } })],
        [makeNode({ id: 'PVTI_b', fields: { Groomed: '2026-08-14' } })],
      ]),
    );
    expect(code).toBe(EXIT_OK);
    expect(promoted(calls)).toEqual(['PVTI_a', 'PVTI_b']);
    expect(text).toContain('Promoted 2 item(s)');
    const scans = calls.filter((call) => call.query.includes('items(first:'));
    expect(scans).toHaveLength(2);
    expect(scans[1]?.query).toContain('after: "CUR1"');
  });

  it('drops archived items', async () => {
    const { calls } = await run(
      ['ready', '--all'],
      withPages([
        [
          makeNode({ id: 'PVTI_a', fields: { Groomed: '2026-08-14' } }),
          makeNode({ id: 'PVTI_z', isArchived: true, fields: { Groomed: '2026-08-14' } }),
        ],
      ]),
    );
    expect(promoted(calls)).toEqual(['PVTI_a']);
  });

  it('fails loud when a page comes back without an item list', async () => {
    const { code, text } = await run(['ready', '--all'], {
      scan: () => ({ stdout: JSON.stringify({ data: { organization: null } }) }),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toMatch(/returned no item list/);
  });

  it('refuses to START a scan below the points floor, and scans nothing', async () => {
    const { code, text, calls } = await run(['ready', '--all'], {
      remaining: 99,
      nodes: [makeNode({ fields: { Groomed: '2026-08-14' } })],
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('99 point(s) left this hour, below the 100-point floor');
    expect(calls.some((call) => call.query.includes('items(first:'))).toBe(false);
    expect(mutations(calls)).toEqual([]);
  });

  it('scans at exactly the floor', async () => {
    const { code } = await run(['ready', '--all'], {
      remaining: 100,
      nodes: [makeNode({ fields: { Groomed: '2026-08-14' } })],
    });
    expect(code).toBe(EXIT_OK);
  });

  // The floor guards the SCAN, and since plan step 4.5 `set` has none: with the ordering
  // field on the issue the band is one `field.priority:"…"` Search, drawing on the search
  // pool rather than on the shared GraphQL points the floor protects. So a pool at 10 points
  // no longer stops `set` — and the assertion that matters is that no board page is read.
  it('does not apply the board floor to the band, which is a search now', async () => {
    const { code, calls } = await run(
      ['set', '--issue', 'gco-portfolio#3', '--priority', 'P1', '--rationale', 'below #7'],
      { remaining: 10 },
    );
    expect(code).toBe(EXIT_OK);
    expect(calls.some((call) => call.query.includes('items(first:'))).toBe(false);
    expect(calls.some((call) => call.query.includes('search('))).toBe(true);
  });
});
