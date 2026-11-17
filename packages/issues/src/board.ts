// The GraphQL item shape, the flat shape the verbs read, the query builders, and the two
// board reads — one issue's item, and the paginated scan.

import { graphqlString } from './gh.js';

/** Every query selects its own cost; `--verbose` and the scan floor read it (proposal §8 rule 6). */
export const RATE_LIMIT_SELECTION = 'rateLimit { cost remaining }';

/** `items(first:N)` on a project — GitHub caps a connection page at 100. */
export const SCAN_PAGE_SIZE = 100;

/**
 * `fieldValues(first:N)` per scanned item.
 *
 * `ProjectV2ItemFieldValueConnection` TAKES NO FIELD-NAME ARGUMENT, so a scan cannot ask for
 * `Status` and `Groomed` by name — this page size is the only lever over how much of an
 * item's value set comes back. Project 6 carries four custom fields plus the built-in
 * `Title` and `Repository` projections — measured `fieldValues.totalCount` runs 4 to 8
 * (2026-09-16) — so 20 covers every item with headroom; an item whose values were truncated
 * would read `undefined` for the fields past the cut. The maximum rose from 7 with the
 * organization's issue fields: a projected issue field reports a project value too.
 */
export const FIELD_VALUE_PAGE_SIZE = 20;

/** Labels read per issue when a scan selects `labels` — `query()` on a label role. */
export const LABEL_PAGE_SIZE = 50;

/** A board of 762 items is eight pages (2026-09-16); this stops a broken cursor spinning forever. */
export const SCAN_PAGE_LIMIT = 50;

/**
 * `projectItems(first:N)` on one issue — how many projects one issue may sit on before this
 * package stops looking for project 6 among them.
 */
const ITEM_PROJECT_PAGE_SIZE = 10;

/** Aliased issues per batched rationale read. A query-size bound, never a cap on the band. */
export const RATIONALE_BATCH_SIZE = 50;

/**
 * `comments(last:N)` per occupant. The newest matching comment is the current rationale,
 * and re-ranking appends rather than edits, so the tail is where it is.
 */
const RATIONALE_COMMENT_PAGE = 20;

/** The flat item every verb reads: field values hoisted to top-level keys. */
export interface FlatItem {
  id?: string;
  isArchived?: boolean;
  title?: string;
  content: FlatContent | null;
  /** When each single-select value was last written, keyed by field name. */
  fieldUpdatedAt?: Record<string, string>;
  [field: string]: unknown;
}

export interface FlatContent {
  type?: string;
  number?: number;
  title?: string;
  url?: string;
  /** `owner/repo` — mapped DOWN from GraphQL's `repository { nameWithOwner }` object. */
  repository?: string;
  /** Label names — mapped down from `labels { nodes { name } }`, present only when selected. */
  labels?: string[];
}

export interface ItemNode {
  id?: string;
  isArchived?: boolean;
  project?: { number?: number } | null;
  content?: {
    __typename?: string;
    number?: number;
    title?: string;
    url?: string;
    repository?: { nameWithOwner?: string } | null;
    labels?: { nodes?: ({ name?: string } | null)[] | null } | null;
    issueFieldValues?: { nodes?: (IssueFieldValueNode | null)[] | null } | null;
  } | null;
  fieldValues?: { nodes?: (FieldValueNode | null)[] | null } | null;
}

/** One `IssueFieldValue` — an organization issue field's value, read off the ISSUE. */
export interface IssueFieldValueNode {
  __typename?: string;
  /** `IssueFieldSingleSelectValue` carries the option under `name`; every other type uses `value`. */
  name?: string;
  value?: string | number;
  field?: { name?: string } | null;
}

/**
 * The organization issue field values on an `Issue`, hoisted by field name exactly as the
 * board hoists project values. Validated against the live schema 2026-09-15.
 *
 * SELECTABLE ON `Issue` ONLY. `PullRequest` carries no such connection, so this never goes
 * into a fragment body shared by both — see `contentSelection`.
 */
export const ISSUE_FIELD_VALUE_SELECTION =
  'issueFieldValues(first: 20) { nodes { __typename ' +
  '... on IssueFieldSingleSelectValue { name field { ... on IssueFieldSingleSelect { name } } } ' +
  '... on IssueFieldDateValue { value field { ... on IssueFieldDate { name } } } ' +
  '... on IssueFieldTextValue { value field { ... on IssueFieldText { name } } } ' +
  '... on IssueFieldNumberValue { value field { ... on IssueFieldNumber { name } } } } }';

/** The value one `IssueFieldValue` carries, whatever its concrete type. */
export function issueFieldValue(value: IssueFieldValueNode | null | undefined): string | number | undefined {
  return value?.__typename === 'IssueFieldSingleSelectValue' ? value.name : value?.value;
}

/** Hoist an issue's own field values onto a flat item, keyed by the field's display name. */
export function hoistIssueFieldValues({
  into,
  nodes,
}: {
  into: FlatItem;
  nodes: readonly (IssueFieldValueNode | null)[] | null | undefined;
}): void {
  for (const value of nodes ?? []) {
    const name = value?.field?.name;
    const read = issueFieldValue(value);
    if (typeof name === 'string' && name.length > 0 && read !== undefined) into[name] = read;
  }
}

export interface FieldValueNode {
  __typename?: string;
  name?: string;
  date?: string;
  text?: string;
  number?: number;
  title?: string;
  updatedAt?: string;
  field?: { name?: string } | null;
}

/** The value carried by one `ProjectV2ItemFieldValue`, whatever its concrete type. */
function projectFieldValue(value: FieldValueNode | null | undefined): string | number | undefined {
  switch (value?.__typename) {
    case 'ProjectV2ItemFieldSingleSelectValue':
      return value.name;
    case 'ProjectV2ItemFieldDateValue':
      return value.date;
    case 'ProjectV2ItemFieldTextValue':
      return value.text;
    case 'ProjectV2ItemFieldNumberValue':
      return value.number;
    case 'ProjectV2ItemFieldIterationValue':
      return value.title;
    default:
      return undefined;
  }
}

/** Keys of a flat item that are never field values. */
const NON_FIELD_KEYS = new Set(['content', 'fieldUpdatedAt']);

/**
 * Read a field value off a flat item.
 *
 * Matching on the name with punctuation and case removed covers every spelling a producer
 * could use, which is why the normaliser can hoist values under the API's own spelling
 * without agreeing on a casing.
 */
export function readItemField(item: unknown, name: string): unknown {
  const wanted = normalizeFieldName(name);
  for (const [key, value] of Object.entries((item ?? {}) as Record<string, unknown>)) {
    if (NON_FIELD_KEYS.has(key)) continue;
    if (normalizeFieldName(key) === wanted) return value;
  }
  return undefined;
}

/**
 * Read a field value off a flat item as text.
 *
 * The normaliser stores text, dates, single-select names and iteration titles as strings and
 * numbers as numbers (`projectFieldValue`, `issueFieldValue`); a value of any other shape has no
 * text and reads as absent, like a missing or `null` one.
 */
export function readItemText(item: unknown, name: string): string | undefined {
  const value = readItemField(item, name);
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : undefined;
}

/** A field name reduced to what identifies it: case and punctuation carry no meaning here. */
export function normalizeFieldName(name: string): string {
  return String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Flatten a GraphQL `ProjectV2Item` into the shape `readItemField` reads.
 *
 * TWO INDEPENDENT MAPPINGS, and the second is the one that bites.
 *
 * 1. FIELD VALUES are nested in a connection keyed by `field.name`, with unset fields ABSENT
 *    rather than empty. They are hoisted to top-level keys.
 * 2. `content.repository` CHANGES TYPE: GraphQL's `Issue.repository` is an object, and two
 *    consumers split the `owner/repo` STRING — `itemLabel` on `/`, and `findItem` against
 *    `` `${owner}/${repo}` ``. Left an object, `findItem` matches nothing and every verb
 *    behind `requireItem` refuses "is not an item in project" on an item that is on the
 *    board. It fails SILENTLY, so the mapping is as much this function's contract as the
 *    field values are.
 *
 * `isArchived` is carried through so `fetchProjectItem` can refuse an archived item rather
 * than write to one. Each single-select's `updatedAt` is kept too: `ready --all` orders
 * its promotions by how long an item has sat at its status.
 *
 * THE ISSUE'S OWN FIELD VALUES ARE HOISTED LAST, and the order is load-bearing. Since
 * `Priority`, `Effort` and `Groomed` moved to the organization (plan step 4.3) they are no
 * longer in the item's `fieldValues` at all, so a board read that did not hoist them would
 * report every item UNGROOMED — `ready --all` would silently promote nothing. Through the
 * migration window both surfaces can carry a value; the ISSUE's wins, because that is where
 * the schema now says the field lives.
 */
export function normaliseProjectItem(node: ItemNode | null | undefined): FlatItem {
  const flat: FlatItem = { content: null };
  const updatedAt: Record<string, string> = {};
  for (const value of node?.fieldValues?.nodes ?? []) {
    const name = value?.field?.name;
    if (typeof name !== 'string' || name.length === 0) continue;
    const read = projectFieldValue(value);
    if (read === undefined) continue;
    flat[name] = read;
    if (typeof value?.updatedAt === 'string') updatedAt[name] = value.updatedAt;
  }

  const content = node?.content ?? null;
  hoistIssueFieldValues({ into: flat, nodes: content?.issueFieldValues?.nodes });
  flat.id = node?.id;
  flat.isArchived = node?.isArchived === true;
  flat.title = content?.title;
  flat.fieldUpdatedAt = updatedAt;
  flat.content =
    content === null
      ? null
      : {
          type: content.__typename,
          number: content.number,
          title: content.title,
          url: content.url,
          repository: content.repository?.nameWithOwner,
          ...(content.labels === undefined || content.labels === null
            ? {}
            : { labels: (content.labels.nodes ?? []).flatMap((label) => (typeof label?.name === 'string' ? [label.name] : [])) }),
        };
  return flat;
}

export interface ScanSelection {
  fields?: string[];
  content: string[];
}

/**
 * Narrow a normalised item to what one scan's consumers actually read.
 *
 * `select` is the CLIENT-SIDE half of a scan's selection; the `content` half is a real query
 * lever and lives in `buildScanQuery`. Field values have no server-side lever at all (see
 * `FIELD_VALUE_PAGE_SIZE`), so naming them here records, at each call site, which fields
 * that scan depends on.
 */
export function selectItem({
  item,
  select,
}: {
  item: FlatItem;
  select: { fields?: string[] };
}): FlatItem {
  const projected: FlatItem = {
    id: item.id,
    isArchived: item.isArchived,
    content: item.content,
    fieldUpdatedAt: item.fieldUpdatedAt,
  };
  for (const field of select.fields ?? []) projected[field] = readItemField(item, field);
  return projected;
}

/**
 * The `content { … }` selection, built from the field names a caller reads.
 *
 * `repository` is expanded to `repository { nameWithOwner }` — the object the normaliser
 * flattens back to a string. `PullRequest` carries the same fields and can sit on a
 * project, so it gets the identical fragment rather than crashing the query.
 *
 * ONE FIELD IS NOT SHARED. `issueFieldValues` exists on `Issue` and not on `PullRequest`, so
 * it goes into the `Issue` fragment alone; put in the shared body it makes the whole request
 * a validation error rather than a missing value.
 */
function contentSelection(fields: readonly string[]): string {
  const shared = fields
    .filter((field) => field !== 'issueFieldValues')
    .map((field) =>
      field === 'repository'
        ? 'repository { nameWithOwner }'
        : field === 'labels'
          ? `labels(first: ${LABEL_PAGE_SIZE}) { nodes { name } }`
          : field,
    )
    .join(' ');
  const issueOnly = fields.includes('issueFieldValues') ? ` ${ISSUE_FIELD_VALUE_SELECTION}` : '';
  return `content { __typename ... on Issue { ${shared}${issueOnly} } ... on PullRequest { ${shared} } }`;
}

/** The `fieldValues { … }` selection — every value type this package knows how to read. */
function fieldValueSelection(): string {
  const field = 'field { ... on ProjectV2FieldCommon { name } }';
  return (
    `fieldValues(first: ${FIELD_VALUE_PAGE_SIZE}) { nodes { __typename ` +
    `... on ProjectV2ItemFieldSingleSelectValue { name updatedAt ${field} } ` +
    `... on ProjectV2ItemFieldDateValue { date ${field} } ` +
    `... on ProjectV2ItemFieldTextValue { text ${field} } ` +
    `... on ProjectV2ItemFieldNumberValue { number ${field} } ` +
    `... on ProjectV2ItemFieldIterationValue { title ${field} } ` +
    '} }'
  );
}

/**
 * The `content` fields a per-issue resolution reads, and NOTHING ELSE.
 *
 * `repository` and `number` build `itemLabel` and match `findItem` against the ref; `title`
 * is what a verb prints beside the label. `url` is deliberately ABSENT: nothing reads
 * `content.url`. `issueFieldValues` is here because `ready --issue` reads the `grooming-gate`
 * off the located item, and since step 4.3 that value lives on the issue.
 */
export const ITEM_CONTENT_FIELDS = ['number', 'title', 'repository', 'issueFieldValues'] as const;

/** One issue's board membership, as a selection on `Issue`. */
function projectItemsSelection(): string {
  return (
    `projectItems(first: ${ITEM_PROJECT_PAGE_SIZE}, includeArchived: true) { nodes { ` +
    `id isArchived project { number } ${contentSelection(ITEM_CONTENT_FIELDS)} ` +
    `${fieldValueSelection()} } }`
  );
}

/**
 * The alias one label lookup is sent under. Bare and index-derived, for the same reason
 * `batchAlias` is: a GraphQL alias is an unquoted name.
 */
export function labelAlias(index: number): string {
  return `l${index}`;
}

/**
 * One issue's project items, its node id, and — when a verb will write a label — that
 * label's node id in the repository and the names the issue already carries: the query
 * that replaces a whole-board download.
 *
 * `projectItems` takes NO project argument, so project 6 is selected client-side on
 * `project { number }`. `includeArchived` is on deliberately: an archived item must be
 * refused by name, not reported as absent from the board.
 *
 * `labels` NAMES THE LABELS, and is a list rather than a flag, because one invocation can
 * need more than one: `set --priority … --escalate` removes `needs-triage` and applies
 * `needs-human` in the same run. Each is looked up under its own alias — an unaliased
 * second `label(name:)` would collide with the first on the reply.
 *
 * The ISSUE's own label names ride along whenever a label was named, and they are the half
 * a lookup cannot answer: `repository.label(name:)` says the label EXISTS, never that this
 * issue carries it, and `set --resolve` is idempotent precisely on that distinction.
 *
 * `extra` is a sibling selection riding the same request — the resolver's, the first time
 * a process needs it, so resolution costs no request of its own.
 */
export function buildItemQuery({
  owner,
  repo,
  number,
  labels = [],
  extra = '',
}: {
  owner: string;
  repo: string;
  number: number;
  labels?: readonly string[];
  extra?: string;
}): string {
  const lookups = labels
    .map((name, index) => `${labelAlias(index)}: label(name: ${graphqlString(name)}) { id } `)
    .join('');
  const carried = labels.length === 0 ? '' : ` labels(first: ${LABEL_PAGE_SIZE}) { nodes { name } }`;
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repo)}) { ` +
    lookups +
    `issue(number: ${Number(number)}) { id${carried} ${projectItemsSelection()} state } } ` +
    `${extra}${extra.length > 0 ? ' ' : ''}${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * Both ends of a `link` in one call: each issue's node id, the child's CURRENT parent, and
 * BOTH ends' board membership.
 *
 * Board membership used to be two further item reads, one per end, made by delegating to
 * `add`. It is folded in here (plan step 1.8) because the query was already naming both
 * issues: the admission check reads what this reply carries.
 */
export function buildLinkQuery({
  child,
  parent,
  extra = '',
}: {
  child: { owner: string; repo: string; number: number };
  parent: { owner: string; repo: string; number: number };
  extra?: string;
}): string {
  return (
    'query { ' +
    `child: repository(owner: ${graphqlString(child.owner)}, name: ${graphqlString(child.repo)}) { ` +
    `issue(number: ${Number(child.number)}) { ` +
    `id number parent { number repository { nameWithOwner } } ${projectItemsSelection()} state } } ` +
    `parent: repository(owner: ${graphqlString(parent.owner)}, name: ${graphqlString(parent.repo)}) { ` +
    `issue(number: ${Number(parent.number)}) { id number ${projectItemsSelection()} state } } ` +
    `${extra}${extra.length > 0 ? ' ' : ''}${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * Is this number a pull request in that repository?
 *
 * Asked ONLY after `repository.issue(number:)` came back null, because it cannot be folded
 * into the happy path: `gh api graphql` exits non-zero whenever the response carries an
 * `errors` array, and probing a pull-request number that is an issue produces exactly that.
 */
export function buildPullRequestProbe({
  owner,
  repo,
  number,
}: {
  owner: string;
  repo: string;
  number: number;
}): string {
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repo)}) { ` +
    `pullRequest(number: ${Number(number)}) { number } } ${RATE_LIMIT_SELECTION} }`
  );
}

/** One page of the board, selecting only what the calling scan reads. */
export function buildScanQuery({
  owner,
  projectNumber,
  content,
  cursor,
}: {
  owner: string;
  projectNumber: number;
  content: readonly string[];
  cursor?: string | null;
}): string {
  const after = cursor === null || cursor === undefined ? '' : `, after: ${graphqlString(cursor)}`;
  return (
    `query { organization(login: ${graphqlString(owner)}) { ` +
    `projectV2(number: ${Number(projectNumber)}) { ` +
    `items(first: ${SCAN_PAGE_SIZE}${after}) { pageInfo { hasNextPage endCursor } nodes { ` +
    `id isArchived ${contentSelection(content)} ${fieldValueSelection()} } } } } ` +
    `${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * The alias one entry of an aliased request is sent under.
 *
 * INDEX-DERIVED AND BARE, which is the whole constraint. A GraphQL alias is an unquoted name
 * — a letter or underscore, then letters, digits or underscores — and `graphqlString`
 * returns a QUOTED literal, so `"o0":` is a syntax error.
 */
export function batchAlias(index: number): string {
  return `o${index}`;
}

export interface RationaleTarget {
  alias: string;
  owner: string;
  repo: string;
  number: number;
  index: number;
}

/**
 * The occupants whose rationales can be fetched, each with its alias.
 *
 * An occupant whose `content` carries no resolvable `owner/repo#N` is dropped rather than
 * aliased: it has nothing to query, and the band print reports it as unavailable.
 */
export function rationaleTargets({ items }: { items: readonly FlatItem[] }): RationaleTarget[] {
  return items
    .map((item, index) => {
      const [owner = '', repo = ''] = String(item.content?.repository ?? '').split('/');
      return { alias: batchAlias(index), owner, repo, number: item.content?.number, index };
    })
    .filter(
      (target): target is RationaleTarget =>
        target.owner.length > 0 && target.repo.length > 0 && Number.isInteger(target.number),
    );
}

/** One aliased query fetching every named occupant's recent comments. */
export function buildRationaleQuery({
  targets,
}: {
  targets: readonly Pick<RationaleTarget, 'alias' | 'owner' | 'repo' | 'number'>[];
}): string {
  const parts = targets.map(
    (target) =>
      `${target.alias}: repository(owner: ${graphqlString(target.owner)}, ` +
      `name: ${graphqlString(target.repo)}) { issue(number: ${Number(target.number)}) ` +
      `{ comments(last: ${RATIONALE_COMMENT_PAGE}) { nodes { body } } } }`,
  );
  return `query { ${parts.join(' ')} ${RATE_LIMIT_SELECTION} }`;
}

/** The board item backing an issue, if the issue is on the board at all. */
export function findItem({
  items,
  issue,
}: {
  items: readonly FlatItem[];
  issue: { owner: string; repo: string; number: number };
}): FlatItem | undefined {
  return items.find(
    (item) =>
      item.content?.number === issue.number &&
      String(item.content?.repository ?? '').toLowerCase() ===
        `${issue.owner}/${issue.repo}`.toLowerCase(),
  );
}

/** `repo#N` for a board item, for printing. */
export function itemLabel(item: FlatItem): string {
  const repo = String(item.content?.repository ?? '')
    .split('/')
    .pop();
  return `${repo}#${item.content?.number}`;
}
