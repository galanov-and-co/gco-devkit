import { describe, expect, it } from 'vitest';

import {
  batchAlias,
  buildItemQuery,
  buildLinkQuery,
  buildPullRequestProbe,
  buildRationaleQuery,
  buildScanQuery,
  normaliseProjectItem,
  rationaleTargets,
  readItemField,
  readItemText,
  selectItem,
  type FlatItem,
} from '../src/board.js';
import { ITEM_CONTENT_FIELDS } from '../src/board.js';
import { extractRationales, latestRationale } from '../src/items.js';
import { buildAddSubIssueMutation, buildCreateIssueMutation, buildSetFieldBatch } from '../src/mutations.js';
import { BOARD_NODES, makeNode } from './helpers.js';

/** A flat item as a caller might hand one over, spelling keys however it likes. */
function flat(fields: Record<string, unknown>): FlatItem {
  return { content: null, ...fields };
}

describe('readItemField', () => {
  it('reads a value however the key was spelled', () => {
    expect(readItemField(flat({ status: 'Ready' }), 'Status')).toBe('Ready');
    expect(readItemField(flat({ Groomed: '2026-08-01' }), 'Groomed')).toBe('2026-08-01');
    expect(readItemField(flat({ 'in progress': 'x' }), 'In Progress')).toBe('x');
  });

  it('returns undefined when the field is absent', () => {
    expect(readItemField(flat({}), 'Groomed')).toBeUndefined();
  });

  it('never reads content or the updatedAt map as a field value', () => {
    const item = normaliseProjectItem(makeNode({ updatedAt: { Status: '2026-08-01T00:00:00Z' } }));
    expect(readItemField(item, 'content')).toBeUndefined();
    expect(readItemField(item, 'fieldUpdatedAt')).toBeUndefined();
  });
});

describe('readItemText', () => {
  it('reads strings, numbers and booleans as text', () => {
    expect(readItemText(flat({ Groomed: '2026-08-01' }), 'Groomed')).toBe('2026-08-01');
    expect(readItemText(flat({ Points: 8 }), 'Points')).toBe('8');
    expect(readItemText(flat({ Done: true }), 'Done')).toBe('true');
    expect(readItemText(flat({ Groomed: '' }), 'Groomed')).toBe('');
  });

  it('reads null, an object and an absent field as absent', () => {
    expect(readItemText(flat({ Groomed: null }), 'Groomed')).toBeUndefined();
    expect(readItemText(flat({ Groomed: { date: '2026-08-01' } }), 'Groomed')).toBeUndefined();
    expect(readItemText(flat({}), 'Groomed')).toBeUndefined();
  });
});

describe('normaliseProjectItem', () => {
  it('hoists every value type out of the fieldValues connection', () => {
    const item = normaliseProjectItem(makeNode({ fields: { Status: 'Ready', Priority: 'P1', Groomed: '2026-08-14' } }));
    expect(readItemField(item, 'Status')).toBe('Ready');
    expect(readItemField(item, 'Priority')).toBe('P1');
    expect(readItemField(item, 'Groomed')).toBe('2026-08-14');
    expect(item.id).toBe('PVTI_item3');
  });

  it('leaves an unset field undefined — the connection omits it, it is not empty', () => {
    expect(readItemField(normaliseProjectItem(makeNode()), 'Groomed')).toBeUndefined();
  });

  it('reads a number field and an iteration field', () => {
    const item = normaliseProjectItem({
      id: 'PVTI_x',
      fieldValues: {
        nodes: [
          { __typename: 'ProjectV2ItemFieldNumberValue', number: 8, field: { name: 'Points' } },
          { __typename: 'ProjectV2ItemFieldIterationValue', title: 'Sprint 4', field: { name: 'Iteration' } },
        ],
      },
    });
    expect(readItemField(item, 'Points')).toBe(8);
    expect(readItemField(item, 'Iteration')).toBe('Sprint 4');
  });

  it('skips a value carrying no field name, and one whose type it cannot read', () => {
    const item = normaliseProjectItem({
      id: 'PVTI_x',
      fieldValues: {
        nodes: [
          { __typename: 'ProjectV2ItemFieldRepositoryValue' },
          { __typename: 'ProjectV2ItemFieldUserValue', field: { name: 'Assignees' } },
        ],
      },
    });
    expect(readItemField(item, 'Assignees')).toBeUndefined();
  });

  it('maps content.repository from the OBJECT back down to the bare string', () => {
    // Left an object, `itemLabel` and `findItem` both fail SILENTLY and every verb behind
    // `requireItem` refuses an item that is demonstrably on the board.
    const item = normaliseProjectItem(makeNode());
    expect(item.content?.repository).toBe('galanov-and-co/gco-portfolio');
    expect(typeof item.content?.repository).toBe('string');
    expect(item.content?.number).toBe(3);
    expect(item.content?.title).toBe('The bootstrap never fetches');
    expect(item.content?.url).toContain('/issues/3');
  });

  it('carries isArchived through', () => {
    expect(normaliseProjectItem(makeNode({ isArchived: true })).isArchived).toBe(true);
    expect(normaliseProjectItem(makeNode()).isArchived).toBe(false);
  });

  it('survives an item with no content at all', () => {
    const item = normaliseProjectItem(makeNode({ content: null }));
    expect(item.content).toBeNull();
    expect(readItemField(item, 'Status')).toBe('Inbox');
  });

  it('keeps each single-select value’s updatedAt, which ready --all orders by', () => {
    const item = normaliseProjectItem(makeNode({ updatedAt: { Status: '2026-08-01T10:00:00Z' } }));
    expect(item.fieldUpdatedAt).toEqual({ Status: '2026-08-01T10:00:00Z' });
  });
});

describe('selectItem', () => {
  it('keeps id, content and only the named fields', () => {
    const item = normaliseProjectItem(makeNode({ fields: { Status: 'Ready', Priority: 'P1', Groomed: '2026-08-14' } }));
    const projected = selectItem({ item, select: { fields: ['Priority'] } });
    expect(readItemField(projected, 'Priority')).toBe('P1');
    expect(readItemField(projected, 'Groomed')).toBeUndefined();
    expect(projected.content?.repository).toBe('galanov-and-co/gco-portfolio');
  });

  it('tolerates a selection naming no fields', () => {
    expect(selectItem({ item: normaliseProjectItem(makeNode()), select: {} }).id).toBe('PVTI_item3');
  });
});

describe('the query builders', () => {
  it('scopes the item query to one issue and asks for archived items too', () => {
    const query = buildItemQuery({ owner: 'galanov-and-co', repo: 'gco-portfolio', number: 79 });
    expect(query).toContain('repository(owner: "galanov-and-co", name: "gco-portfolio")');
    expect(query).toContain('issue(number: 79)');
    expect(query).toContain('includeArchived: true');
    // `projectItems` takes no project argument, so the project is picked client-side.
    expect(query).not.toContain('projectItems(first: 10, project');
    expect(query).toContain('project { number }');
    expect(query).toContain('repository { nameWithOwner }');
    expect(query).toContain('rateLimit { cost remaining }');
  });

  it('asks for a label only when a verb will write it, and carries a sibling selection', () => {
    const plain = buildItemQuery({ owner: 'o', repo: 'r', number: 1 });
    expect(plain).not.toContain('label(name:');
    expect(plain).not.toContain('labels(first:');
    const query = buildItemQuery({ owner: 'o', repo: 'r', number: 1, labels: ['needs-triage'], extra: 'resolver: x' });
    expect(query).toContain('l0: label(name: "needs-triage") { id }');
    expect(query).toContain('resolver: x rateLimit');
  });

  // One invocation can write two: `set --priority … --escalate` drops `needs-triage` and
  // applies `needs-human`. Unaliased, the second lookup would overwrite the first on the reply.
  it('aliases every named label, and reads back the names the ISSUE carries', () => {
    const query = buildItemQuery({ owner: 'o', repo: 'r', number: 1, labels: ['needs-triage', 'needs-human'] });
    expect(query).toContain('l0: label(name: "needs-triage") { id }');
    expect(query).toContain('l1: label(name: "needs-human") { id }');
    // The lookup says the label EXISTS; only this says the issue is carrying it.
    expect(query).toContain('issue(number: 1) { id labels(first: 50) { nodes { name } }');
  });

  it('probes a pull request separately, never inside the happy path', () => {
    // Folded in, it would make every SUCCESSFUL resolution report failure: `gh api graphql`
    // exits non-zero whenever an `errors` array is present.
    expect(buildItemQuery({ owner: 'o', repo: 'r', number: 1 })).not.toContain('pullRequest');
    expect(buildPullRequestProbe({ owner: 'o', repo: 'r', number: 1 })).toContain('pullRequest(number: 1)');
  });

  it('pages the scan and carries only the content the caller named', () => {
    const first = buildScanQuery({ owner: 'galanov-and-co', projectNumber: 6, content: ['number', 'repository'] });
    expect(first).toContain('items(first: 100)');
    expect(first).not.toContain('after:');
    expect(first).toContain('pageInfo { hasNextPage endCursor }');
    expect(first).toContain('repository { nameWithOwner }');
    expect(first).not.toContain(' url ');

    const next = buildScanQuery({ owner: 'galanov-and-co', projectNumber: 6, content: ['number'], cursor: 'CURSOR==' });
    expect(next).toContain('items(first: 100, after: "CURSOR==")');
  });

  it("asks the link query for the child's parent and both ends' ids and board membership", () => {
    const query = buildLinkQuery({
      child: { owner: 'galanov-and-co', repo: 'gco-portfolio', number: 79 },
      parent: { owner: 'galanov-and-co', repo: 'gco-portfolio', number: 81 },
    });
    expect(query).toContain('child: repository(owner: "galanov-and-co", name: "gco-portfolio")');
    expect(query).toContain('issue(number: 79) { id number parent { number repository { nameWithOwner } }');
    expect(query).toContain('issue(number: 81) { id number projectItems(');
    // Membership rides the same request: one `projectItems` selection per end.
    expect(query.match(/projectItems\(/g)).toHaveLength(2);
  });

  it('never offers replaceParent in the sub-issue mutation', () => {
    const mutation = buildAddSubIssueMutation({
      parentId: 'I_parent81',
      childUrl: 'https://github.com/galanov-and-co/gco-portfolio/issues/79',
    });
    expect(mutation).toContain('issueId: "I_parent81"');
    expect(mutation).toContain('subIssueUrl: "https://github.com/galanov-and-co/gco-portfolio/issues/79"');
    expect(mutation).not.toContain('replaceParent');
  });

  it('states the fieldValues page size, the one lever a scan has over field values', () => {
    expect(buildScanQuery({ owner: 'o', projectNumber: 6, content: ['number'] })).toContain('fieldValues(first: 20)');
  });

  it('sends free text as variables, never inlined into the document', () => {
    const mutation = buildCreateIssueMutation({ repositoryId: 'R_1', labelId: 'LA_1', issueTypeId: 'IT_1' });
    expect(mutation).toContain('mutation($title: String!, $body: String!)');
    expect(mutation).toContain('title: $title, body: $body');
    expect(mutation).toContain('issueTypeId: "IT_1"');
  });
});

describe('the batched rationale read', () => {
  it('generates bare, index-derived aliases', () => {
    // A GraphQL alias is an unquoted name; `graphqlString` returns a quoted literal.
    expect(batchAlias(0)).toBe('o0');
    expect(batchAlias(39)).toBe('o39');
    expect(batchAlias(0)).toMatch(/^[_A-Za-z][_0-9A-Za-z]*$/);
  });

  it('derives one target per occupant and keeps the occupant index', () => {
    const targets = rationaleTargets({ items: BOARD_NODES.map((node) => normaliseProjectItem(node)) });
    expect(targets).toHaveLength(2);
    expect(targets[1]).toMatchObject({ alias: 'o1', owner: 'galanov-and-co', repo: 'gco-devkit', number: 7, index: 1 });
  });

  it('drops an occupant with no resolvable owner/repo#N rather than aliasing it', () => {
    const targets = rationaleTargets({ items: [{ content: null }, { content: { repository: 'galanov-and-co/x' } }] });
    expect(targets).toEqual([]);
  });

  it('builds one query carrying every alias', () => {
    const query = buildRationaleQuery({
      targets: [
        { alias: 'o0', owner: 'galanov-and-co', repo: 'gco-devkit', number: 7 },
        { alias: 'o1', owner: 'galanov-and-co', repo: 'gco-wiki', number: 100 },
      ],
    });
    expect(query).toContain('o0: repository(owner: "galanov-and-co", name: "gco-devkit")');
    expect(query).toContain('o1: repository(owner: "galanov-and-co", name: "gco-wiki")');
    expect(query).toContain('comments(last: 20)');
  });

  it('reads the NEWEST rationale, since re-ranking appends rather than edits', () => {
    expect(
      latestRationale([
        { body: '**Grooming rationale**\n\nfirst pass\nand more' },
        { body: 'unrelated chatter' },
        { body: '**Grooming rationale**\n\nre-ranked against #7' },
      ]),
    ).toBe('re-ranked against #7');
  });

  it('says which kind of nothing it found', () => {
    expect(latestRationale([{ body: 'chatter' }])).toBe('(no rationale recorded)');
    expect(latestRationale(undefined)).toBe('(no rationale recorded)');
  });

  it('degrades exactly the aliases the response could not resolve', () => {
    const found = extractRationales({
      data: {
        o0: { issue: null },
        o1: { issue: { comments: { nodes: [{ body: '**Grooming rationale**\n\nkept' }] } } },
      },
      targets: [
        { alias: 'o0', index: 0 },
        { alias: 'o1', index: 1 },
        { alias: 'o2', index: 2 },
      ],
    });
    expect(found.get(0)).toBe('(rationale unavailable)');
    expect(found.get(1)).toBe('kept');
    expect(found.get(2)).toBe('(rationale unavailable)');
  });

  it('aliases a batched field write the same bare way', () => {
    const mutation = buildSetFieldBatch([
      { projectId: 'P', itemId: 'A', fieldId: 'F', value: { optionId: 'O' } },
      { projectId: 'P', itemId: 'B', fieldId: 'F', value: { optionId: 'O' } },
    ]);
    expect(mutation).toContain('o0: updateProjectV2ItemFieldValue(');
    expect(mutation).toContain('o1: updateProjectV2ItemFieldValue(');
    expect(mutation).not.toContain('"o0"');
  });
});

describe('the content selection', () => {
  // `ready --issue` reads the grooming gate off the located item, and since plan step 4.3
  // that value is on the ISSUE. Dropping it from this list left the whole suite green while
  // the verb read every item as ungroomed — so the list itself is asserted, not just what a
  // verb does with the reply a fixture happened to build.
  it('asks the per-issue item query for the organization values too', () => {
    expect([...ITEM_CONTENT_FIELDS]).toContain('issueFieldValues');
    const query = buildItemQuery({ owner: 'galanov-and-co', repo: 'gco-wiki', number: 7 });
    expect(query).toContain('issueFieldValues(first:');
    expect(query).toContain('... on IssueFieldDateValue');
  });

  it('puts the organization values on the Issue side only — PullRequest has no such field', () => {
    const query = buildItemQuery({ owner: 'galanov-and-co', repo: 'gco-wiki', number: 7 });
    const pullRequestSide = /\.\.\. on PullRequest \{ (.*?) \}/.exec(query)?.[1] ?? '';
    expect(pullRequestSide).not.toBe('');
    expect(pullRequestSide).not.toContain('issueFieldValues');
  });
});
