// `query()` (plan step 2.7) and `issues list` (step 2.8): role filters, the cost decision —
// one Search request for an issue-field filter, board pages for a `Status` filter — and the
// selection `ready --all` shares.

import { describe, expect, it } from 'vitest';

import type { FlatItem } from '../src/board.js';
import { createVerbContext } from '../src/context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, type GhResult } from '../src/gh.js';
import { carriersOf, describeQueryItem, orderingField, planQuery, query, querySearchText, SEARCH_RESULT_CAP } from '../src/query.js';
import { loadSchema } from '../src/schema/load.js';
import { ROLES, type IssueSchema } from '../src/schema/types.js';
import { fieldName } from '../src/schema/vocabulary.js';
import { fieldWrites, makeGh, makeNode, run, scanPage, type Board, type Call } from './helpers.js';
import { mutatedSchema, withoutRole, type RawSchema } from './schema-fixtures.js';

const shipped = loadSchema();

/**
 * ONE issue-field carrier (`Approved`: `human-gated`) and ONE label carrier (`bot`:
 * `pr-check-exempt`), and nothing else carrying either role.
 *
 * The carrier is pushed, not borrowed — and since step 5.1 the shipped carriers are STRIPPED
 * first, which is the same discipline one step further. Until step 4.12a the fixtures here
 * reached for the shipped schema's `Start date` because nothing read or wrote it; deleting it
 * took sixteen tests with it. Reaching for a role because the shipped file happened to leave
 * it spare is the same coupling: step 5.1 gave `needs-human` `human-gated` and `no-issue`
 * `pr-check-exempt`, and every assertion below that says "the carriers are exactly these two"
 * would have started reading the shipped label set instead of the fixture's own declaration.
 */
function issueSide(raw: RawSchema): void {
  withoutRole(raw, 'human-gated');
  withoutRole(raw, 'pr-check-exempt');
  raw.fields.push({ name: 'Approved', key: 'approved', location: 'issue_field', type: 'date', verify: 'exists', roles: ['human-gated'], written_by: [] });
  raw.labels.find((label) => label['key'] === 'bot')!['roles'] = ['pr-check-exempt'];
}

function issueSideSchema(): IssueSchema {
  return mutatedSchema(issueSide);
}

/** `issueSideSchema()` with the ordering field put back on the project, as it stood before step 4.3. */
function orderingOnProject(): IssueSchema {
  return mutatedSchema((raw) => {
    issueSide(raw);
    const priority = raw.fields.find((field) => field['key'] === 'priority')!;
    priority['location'] = 'project_field';
    delete priority['pinned_to'];
  });
}

/**
 * The shipped schema with NOTHING carrying `human-gated` — the fixture for the two assertions
 * about an uncarried role.
 *
 * Since step 5.1 all nine roles are carried, so there is no spare role left to name; the
 * property under test is what `planQuery` does when a role has no carriers, which is a
 * property of `planQuery` and not of which role the shipped file forgot to use. The fixture
 * declares the absence, so the property survives the next label that takes a role.
 */
function uncarried(): IssueSchema {
  return mutatedSchema((raw) => withoutRole(raw, 'human-gated'));
}

/** A search reply of issues, one page. */
function searchReply(numbers: readonly number[], { total = numbers.length, next = null as string | null } = {}): Partial<GhResult> {
  return {
    code: 0,
    stdout: JSON.stringify({
      data: {
        search: {
          issueCount: total,
          pageInfo: { hasNextPage: next !== null, endCursor: next },
          nodes: numbers.map((number) => ({
            __typename: 'Issue',
            number,
            title: `issue ${number}`,
            url: `https://github.com/galanov-and-co/gco-wiki/issues/${number}`,
            repository: { nameWithOwner: 'galanov-and-co/gco-wiki' },
            issueFieldValues: { nodes: [] },
          })),
        },
        rateLimit: { cost: 1, remaining: 4_000 },
      },
    }),
  };
}

/** Run `query()` against a double, with a schema. */
async function runQuery(schema: IssueSchema, board: Board, filter: Parameters<typeof query>[0] extends infer F ? Omit<F & object, 'context'> : never) {
  const { gh, calls } = makeGh(board);
  const context = createVerbContext({ gh, schema, log: () => undefined });
  const result = await query({ context, ...filter });
  return { result, calls };
}

const pools = (calls: readonly Call[]): Record<string, number> =>
  calls.reduce<Record<string, number>>((counts, call) => ({ ...counts, [call.pool]: (counts[call.pool] ?? 0) + 1 }), {});

describe('planQuery — the cost decision', () => {
  it('reads the board for the canonical call: Status is a project field', () => {
    const planned = planQuery(shipped, { role: 'startable', not: { role: 'human-gated' }, sort: 'canonical' });
    expect(planned.ok && planned.plan.read).toBe('board');
  });

  it('reads Search when every carrier is an organization issue field or a label', () => {
    const planned = planQuery(issueSideSchema(), { role: 'pr-check-exempt', not: { role: 'human-gated' } });
    expect(planned.ok && planned.plan.read).toBe('search');
    expect(planned.ok && querySearchText(issueSideSchema(), planned.plan)).toBe('project:galanov-and-co/6 label:"bot" no:field.approved');
  });

  // The sort is what used to force the board here, and since plan step 4.3 moved `Priority`
  // to the organization it no longer does — so the two halves are asserted against schemas
  // that differ ONLY in the ordering field's location.
  it('reads the board for a canonical sort only while the ordering field is on the project', () => {
    const onIssue = planQuery(issueSideSchema(), { role: 'pr-check-exempt', sort: 'canonical' });
    expect(onIssue.ok && onIssue.plan.read).toBe('search');
    const onProject = planQuery(orderingOnProject(), { role: 'pr-check-exempt', sort: 'canonical' });
    expect(onProject.ok && onProject.plan.read).toBe('board');
  });

  it('ORs a role carried by several options, and negates each carrier of a `not` role', () => {
    expect(carriersOf(shipped, 'post-promotion').map((carrier) => (carrier.kind === 'option' ? carrier.option.key : carrier.kind))).toEqual([
      'in-progress',
      'done',
    ]);
    const planned = planQuery(issueSideSchema(), { role: ['pr-check-exempt', 'human-gated'] });
    expect(planned.ok && querySearchText(issueSideSchema(), planned.plan)).toBe('project:galanov-and-co/6 label:"bot" has:field.approved');
  });

  it('a `not` role nobody carries excludes nothing; a `role` nobody carries is refused', () => {
    // Against `uncarried()`, not the shipped schema: the two halves are about a role WITH NO
    // CARRIERS, and `toEqual([])` against the shipped file only ever held because nothing had
    // taken `human-gated` yet. `excluded` is asserted empty rather than `ok` being true —
    // "excludes nothing" is a claim about the plan, and a plan that merely did not refuse
    // would satisfy `ok` while excluding whatever it liked.
    const schema = uncarried();
    expect(carriersOf(schema, 'human-gated')).toEqual([]);
    const planned = planQuery(schema, { role: 'startable', not: { role: 'human-gated' } });
    expect(planned.ok && planned.plan.excluded).toEqual([]);
    const refused = planQuery(schema, { role: 'human-gated' });
    expect(!refused.ok && refused.message[0]).toContain('no schema entry carries the role `human-gated`');
  });

  it('the shipped schema carries every role — there is no spare one left to borrow', () => {
    // The canary the assertion above used to be. It belongs here, stated as itself: if a role
    // ever goes uncarried again, this fails and says so, instead of a fixture silently
    // becoming able to borrow it.
    expect(ROLES.filter((role) => carriersOf(shipped, role).length === 0)).toEqual([]);
  });

  it('refuses a word that is not a role, and a limit that is not a positive whole number', () => {
    const unknown = planQuery(shipped, { role: 'leasable' as never });
    expect(!unknown.ok && unknown.message[0]).toContain('`leasable` is not a role');
    expect(planQuery(shipped, { role: 'startable', limit: 0 }).ok).toBe(false);
  });
});

describe('query() — what it reads and what it returns', () => {
  it('an issue-field filter issues ONE Search request and no board page', async () => {
    const { result, calls } = await runQuery(issueSideSchema(), { fail: (call) => (call.query.includes('search(') ? searchReply([4, 2]) : undefined) }, {
      role: 'human-gated',
    });
    expect(result.ok && result.read).toBe('search');
    expect(pools(calls)).toEqual({ search: 1 });
    expect(calls[0]?.variables['q']).toBe('project:galanov-and-co/6 has:field.approved');
    expect(result.ok && result.items.map((item) => item.content?.number)).toEqual([4, 2]);
  });

  it('pages Search only past 100 matches, and refuses a listing search cannot complete', async () => {
    let page = 0;
    const paged = await runQuery(
      issueSideSchema(),
      { fail: (call) => (call.query.includes('search(') ? searchReply([page++], { total: 150, next: page === 1 ? 'C1' : null }) : undefined) },
      { role: 'human-gated' },
    );
    expect(pools(paged.calls)).toEqual({ search: 2 });
    expect(paged.calls[1]?.variables['after']).toBe('C1');

    const capped = await runQuery(
      issueSideSchema(),
      { fail: (call) => (call.query.includes('search(') ? searchReply([1], { total: SEARCH_RESULT_CAP + 1 }) : undefined) },
      { role: 'human-gated' },
    );
    expect(!capped.result.ok && capped.result.message[0]).toContain('could not be complete');
  });

  it('a Status filter issues board pages and no Search request', async () => {
    const nodes = [makeNode({ id: 'A', fields: { status: 'Ready' } }), makeNode({ id: 'B', fields: { status: 'Inbox' } })];
    const { result, calls } = await runQuery(
      shipped,
      { scan: (call) => (call.query.includes('after:') ? scanPage(nodes.slice(1)) : scanPage(nodes.slice(0, 1), 'C1')) },
      { role: 'startable', not: { role: 'human-gated' }, sort: 'canonical' },
    );
    expect(result.ok && result.read).toBe('board');
    expect(pools(calls)).toEqual({ graphql: 2 });
    expect(result.ok && result.items.map((item) => item.id)).toEqual(['A']);
  });

  it('a role on two options selects either; canonical order and limit apply after the filter', async () => {
    const nodes = [
      makeNode({ id: 'done-p2', fields: { status: 'Done', priority: 'P2' } }),
      makeNode({ id: 'wip-p0', fields: { status: 'In Progress', priority: 'P0' } }),
      makeNode({ id: 'ready-p0', fields: { status: 'Ready', priority: 'P0' } }),
    ];
    const { result } = await runQuery(shipped, { nodes }, { role: 'post-promotion', sort: 'canonical', limit: 1 });
    expect(result.ok && result.items.map((item) => item.id)).toEqual(['wip-p0']);
    expect(result.ok && result.matched).toBe(2);
  });

  it('selects labels on the board read only when a label carrier needs them', async () => {
    const schema = mutatedSchema((raw) => {
      raw.labels.find((label) => label['key'] === 'bot')!['roles'] = ['pr-check-exempt', 'human-gated'];
    });
    const labelled = makeNode({ id: 'bot', fields: { status: 'Ready' } });
    (labelled.content as { labels?: unknown }).labels = { nodes: [{ name: 'bot' }] };
    const nodes = [labelled, makeNode({ id: 'plain', fields: { status: 'Ready' } })];
    const { result, calls } = await runQuery(schema, { nodes }, { role: 'startable', not: { role: 'human-gated' } });
    expect(calls[0]?.query).toContain('labels(first: 50) { nodes { name } }');
    expect(result.ok && result.items.map((item) => item.id)).toEqual(['plain']);

    const unlabelled = await runQuery(shipped, { nodes }, { role: 'startable' });
    expect(unlabelled.calls[0]?.query).not.toContain('labels(');
  });

  it('returns exactly the set `ready --all` promotes, because ready --all selects through it', async () => {
    const nodes = [
      makeNode({ id: 'P1', fields: { status: 'Inbox', priority: 'P1', groomed: '2026-08-01' } }),
      makeNode({ id: 'ungroomed', fields: { status: 'Inbox' } }),
      makeNode({ id: 'P0', fields: { status: 'Inbox', priority: 'P0', groomed: '2026-08-02' } }),
      makeNode({ id: 'ready', fields: { status: 'Ready', groomed: '2026-08-02' } }),
    ];
    const { result } = await runQuery(shipped, { nodes }, { role: ['entry-state', 'grooming-gate'], sort: 'canonical' });
    const promoted = await run(['ready', '--all', '--limit', '50'], { nodes });
    expect(promoted.code).toBe(EXIT_OK);
    const ids = fieldWrites(promoted.calls).map((write) => write.itemId);
    expect(result.ok && result.items.map((item) => item.id)).toEqual(ids);
    expect(ids).toEqual(['P0', 'P1']);
  });
});

describe('issues list', () => {
  const nodes = [
    makeNode({ id: 'r1', fields: { status: 'Ready', priority: 'P2' } }),
    makeNode({ id: 'r2', fields: { status: 'Ready', priority: 'P0' } }),
    makeNode({ id: 'i1', fields: { status: 'Inbox' } }),
  ];

  it('lists the items carrying a role in canonical order, and says what it read', async () => {
    const { code, lines } = await run(['list', '--role', 'startable', '--not', 'human-gated'], { nodes });
    expect(code).toBe(EXIT_OK);
    expect(lines[0]).toBe('issues list: 2 item(s) carrying startable, not human-gated (read: board).');
    expect(lines.slice(1)).toEqual([
      '  gco-portfolio#3  Ready  P0  The bootstrap never fetches',
      '  gco-portfolio#3  Ready  P2  The bootstrap never fetches',
    ]);
  });

  it('honours --limit and says how many more there are', async () => {
    const { code, lines } = await run(['list', '--role', 'startable', '--limit', '1'], { nodes });
    expect(code).toBe(EXIT_OK);
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('  … and 1 more beyond --limit 1.');
  });

  it('refuses without --role, with an unknown role, and with a malformed --limit — before any call', async () => {
    for (const argv of [['list'], ['list', '--role', 'leasable'], ['list', '--role', 'startable', '--limit', 'ten']]) {
      const { code, calls } = await run(argv, { nodes });
      expect(code, argv.join(' ')).toBe(EXIT_REFUSED);
      expect(calls).toEqual([]);
    }
  });

  it('refuses a role the loaded schema gives no carrier — before any call', async () => {
    // The fourth refusal, split out and driven against a schema that DECLARES the absence.
    // It rode in the loop above on `human-gated`, which was refused only because the shipped
    // label set had not yet claimed that role; step 5.1 claimed it, and the row would have
    // gone green against a `list` that had stopped refusing at all.
    const { code, calls } = await run(['list', '--role', 'human-gated'], { nodes }, { schema: uncarried() });
    expect(code).toBe(EXIT_REFUSED);
    expect(calls).toEqual([]);
  });

  it('exits 2 when the read fails', async () => {
    const { code, text } = await run(['list', '--role', 'startable'], {
      scan: () => ({ code: 1, stdout: '', stderr: 'gh: HTTP 502' }),
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('HTTP 502');
  });
});

describe('describeQueryItem', () => {
  const status = fieldName(shipped, 'status');
  const band = orderingField(shipped).name;
  const item = (fields: Record<string, unknown>): FlatItem => ({
    content: { repository: 'galanov-and-co/gco-x', number: 3, title: 'A title' },
    ...fields,
  });

  it('prints the status and band cells', () => {
    expect(describeQueryItem(shipped, item({ [status]: 'Ready', [band]: 'P1' }))).toBe('gco-x#3  Ready  P1  A title');
  });

  it('omits a null status or band cell, as it omits an absent one', () => {
    expect(describeQueryItem(shipped, item({ [status]: null, [band]: 'P1' }))).toBe('gco-x#3  P1  A title');
    expect(describeQueryItem(shipped, item({ [band]: 'P1' }))).toBe('gco-x#3  P1  A title');
    expect(describeQueryItem(shipped, item({ [status]: 'Ready', [band]: null }))).toBe('gco-x#3  Ready  A title');
  });
});
