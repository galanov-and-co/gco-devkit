// `query()`: the one selection function `issues list`, `ready --all` and the agent hub share
// (plan step 2.7; proposal §7; RFC §13). Filters are ROLES — never display strings — and the
// function, not its caller, decides what the read costs.
//
//   query({ context, role: 'startable', not: { role: 'human-gated' }, sort: 'canonical' })
//
// WHAT A ROLE SELECTS. A role sits on a schema entry, and the entry decides what "carries it"
// means for an item:
//
// | The role sits on | An item carries it when |
// |---|---|
// | a single-select OPTION | that field's value is the option |
// | a FIELD | the field has any value |
// | a LABEL | the issue carries the label |
//
// A role on several entries is carried when ANY holds (`post-promotion` is `In Progress` or
// `Done`). `role` given as a list must ALL be carried; `not` excludes an item carrying ANY of
// its roles. A `not` role no entry carries excludes nothing, while a `role` no entry carries is
// refused, because it can only be a caller's mistake.
//
// `human-gated` IS CARRIED: the `needs-human` label declares it, so the canonical call above
// is a real exclusion — an escalated item is not offered as work to pick up. Measured
// 2026-09-16 against the live store: `issues list --role human-gated` returns 39 items.
//
// THE CHEAPEST READ, decided once, here:
//
// | Every carrier the call touches is | Read |
// |---|---|
// | an organization issue field or a label | ONE Search request (paged only past 100 matches), in the `search` pool |
// | anything on the project (e.g. `Status`) | the board scan, 100 items a page, in the `graphql` pool |
//
// `sort: 'canonical'` touches the `ordering` field; since step 4.3 moved `Priority` to the
// organization a canonical sort no longer forces a board read by itself. Both reads select the
// same population — the board's items that are issues or pull requests: the search is scoped to
// `project:<organization>/<number>`, measured 2026-09-15 at 687 results against the board's
// `items.totalCount` of 687.
//
// A BOARD READ STILL CARRIES ISSUE-FIELD VALUES, and it must: the board's `fieldValues` hold
// project fields only, so `ready --all`'s grooming gate would read every item as ungroomed.
// The scan asks the ISSUE for them, in the same request — see `hoistIssueFieldValues`.
//
// THE SEARCH QUALIFIERS (`ISSUE_ADVANCED`): `field.<name as kebab-case>:"<option>"`,
// `has:`/`no:field.<name>`, `label:"<name>"`, each negated with `-` (or `no:` for `has:`).
// Measured 2026-09-15, `org:galanov-and-co`, against 717 issues and 1 110 pull requests:
//
// | Query | Matches | What it shows |
// |---|---|---|
// | `no:field.start-date` | 1 827 | the kebab-cased field name resolves — every issue and PR |
// | `no:field.bogus-xyz-field` | 0 | an unknown field name makes the WHOLE query empty |
// | `field.start-date:2026-01-01` | 0 | a parseable value predicate is really evaluated |
// | `field.start-date:"not-a-date"` | 717 | an UNPARSEABLE value is dropped, leaving every issue |
// | `field.start-date:*` | 717 | `*` is NOT a has-filter; it matches everything |
// | `has:field.start-date` | 0 | the has-filter, understood: it and `no:` partition the 717 |
// | `project:galanov-and-co/6 field.start-date:"P1"` | 693 | THE WHOLE BOARD — a dropped predicate |
//
// Three consequences. `field.<name>:*` must never be used as "has a value" — it is the vacuous
// form. A value predicate is proven to be evaluated, though no issue in the organization
// carried an issue-field value on that date, so the positive side of the option-value form is
// first provable after the values are copied (plan step 4.13). And — the one that shapes the
// code — A BROKEN VALUE QUALIFIER RETURNS EVERYTHING, not nothing: the last row is a board
// scope with a value predicate the field cannot parse, and it matched all 693 items. So a
// caller may NOT treat a search reply as filtered. `set --priority` re-asserts the band on
// what came back and refuses a broad match; see `printBand`.

import {
  hoistIssueFieldValues,
  ISSUE_FIELD_VALUE_SELECTION,
  itemLabel,
  readItemField,
  readItemText,
  type FlatItem,
  type IssueFieldValueNode,
  type ItemNode,
} from './board.js';
import { runGraphql, type VerbContext } from './context.js';
import type { Failure } from './items.js';
import { scanProjectItems } from './items.js';
import { deriveKey } from './schema/key.js';
import { ROLES, type IssueSchema, type Role, type SchemaField, type SchemaLabel, type SchemaOption } from './schema/types.js';
import { fieldName } from './schema/vocabulary.js';

export type QueryRead = 'board' | 'search';

export interface QueryFilter {
  /** Roles every selected item carries. */
  role?: Role | readonly Role[];
  /** Roles no selected item carries. */
  not?: { role: Role | readonly Role[] };
  /** `canonical`: ordering band, then longest at its `Status` (board reads only), then issue number, then repository. */
  sort?: 'canonical';
  /** At most this many items, after sorting. */
  limit?: number;
}

export type QueryResult =
  | {
      ok: true;
      /** The selected items, sorted and limited. Board reads carry each item's id; search reads carry none. */
      items: FlatItem[];
      /** How many matched before `limit`. */
      matched: number;
      read: QueryRead;
    }
  | Failure;

/** One schema entry that carries a role, and so one test an item passes or fails. */
export type Carrier =
  | { kind: 'option'; field: SchemaField; option: SchemaOption }
  | { kind: 'field'; field: SchemaField }
  | { kind: 'label'; label: SchemaLabel };

/** Every schema entry carrying a role. */
export function carriersOf(schema: IssueSchema, role: Role): Carrier[] {
  return [
    ...schema.fields.flatMap((field): Carrier[] => [
      ...(field.roles.includes(role) ? [{ kind: 'field' as const, field }] : []),
      ...(field.options ?? []).filter((option) => option.roles.includes(role)).map((option) => ({ kind: 'option' as const, field, option })),
    ]),
    ...schema.labels.filter((label) => label.roles.includes(role)).map((label) => ({ kind: 'label' as const, label })),
  ];
}

const asList = (roles: Role | readonly Role[] | undefined): readonly Role[] =>
  roles === undefined ? [] : typeof roles === 'string' ? [roles] : roles;

function onProject(carrier: Carrier): boolean {
  return carrier.kind !== 'label' && carrier.field.location === 'project_field';
}

/** The single `ordering` field — the loader guarantees exactly one. */
export function orderingField(schema: IssueSchema): SchemaField {
  const field = schema.fields.find((entry) => entry.roles.includes('ordering'));
  if (field === undefined) throw new Error('issue schema: no ordering field — the loader should have refused it');
  return field;
}

export interface QueryPlan {
  read: QueryRead;
  /** One carrier list per required role; an item must satisfy each list. */
  required: Carrier[][];
  /** Carriers an item must satisfy none of. */
  excluded: Carrier[];
}

/** Decide what `query()` will read, without reading. Pure — the cost decision, testable alone. */
export function planQuery(schema: IssueSchema, filter: QueryFilter): { ok: true; plan: QueryPlan } | Failure {
  const unknown = [...asList(filter.role), ...asList(filter.not?.role)].filter((role) => !(ROLES as readonly string[]).includes(role));
  if (unknown.length > 0) {
    return { ok: false, message: [`issues query: \`${unknown.join('`, `')}\` is not a role. Roles: ${ROLES.join(', ')}.`] };
  }
  const required = asList(filter.role).map((role) => ({ role, carriers: carriersOf(schema, role) }));
  const uncarried = required.filter((entry) => entry.carriers.length === 0).map((entry) => entry.role);
  if (uncarried.length > 0) {
    return {
      ok: false,
      message: [`issues query: no schema entry carries the role \`${uncarried.join('`, `')}\`, so nothing could be selected by it.`],
    };
  }
  if (filter.limit !== undefined && (!Number.isInteger(filter.limit) || filter.limit < 1)) {
    return { ok: false, message: [`issues query: limit must be a positive whole number, not ${String(filter.limit)}.`] };
  }
  const excluded = asList(filter.not?.role).flatMap((role) => carriersOf(schema, role));
  const touched = [...required.flatMap((entry) => entry.carriers), ...excluded];
  const sortOnProject = filter.sort === 'canonical' && orderingField(schema).location === 'project_field';
  return {
    ok: true,
    plan: {
      read: sortOnProject || touched.some(onProject) ? 'board' : 'search',
      required: required.map((entry) => entry.carriers),
      excluded,
    },
  };
}

/** Whether an item passes one carrier's test. */
function carries(item: FlatItem, carrier: Carrier): boolean {
  if (carrier.kind === 'label') return (item.content?.labels ?? []).includes(carrier.label.name);
  const value = readItemField(item, carrier.field.name);
  if (carrier.kind === 'option') return value === carrier.option.name;
  return (readItemText(item, carrier.field.name) ?? '').trim().length > 0;
}

/** Whether an item carries a role — the test `query()` applies, for a caller holding items already read. */
export function carriesRole(schema: IssueSchema, item: FlatItem, role: Role): boolean {
  return carriersOf(schema, role).some((carrier) => carries(item, carrier));
}

function matches(item: FlatItem, plan: QueryPlan): boolean {
  return plan.required.every((carriers) => carriers.some((carrier) => carries(item, carrier))) && !plan.excluded.some((carrier) => carries(item, carrier));
}

/** Code-unit order: the same in a Worker and in Node, whatever the runtime locale (portfolio/rules/i18n.md §4). */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The canonical order: the `ordering` field's band (its first option first, an unbanded item
 * last), then the item that has sat at its `Status` longest, then the issue number, then the
 * repository.
 *
 * "Longest at status" is the `Status` value's own `updatedAt`, which only the board carries;
 * an item whose timestamp is unreadable sorts after every item whose timestamp is known — it
 * cannot be shown to have waited longer.
 */
export function canonicalOrder(schema: IssueSchema, items: readonly FlatItem[]): FlatItem[] {
  const ordering = orderingField(schema);
  const bands = (ordering.options ?? []).map((option) => option.name);
  const status = fieldName(schema, 'status');
  const band = (item: FlatItem): number => {
    const index = bands.indexOf(readItemText(item, ordering.name) ?? '');
    return index === -1 ? bands.length : index;
  };
  const since = (item: FlatItem): number => {
    const stamp = Date.parse(item.fieldUpdatedAt?.[status] ?? '');
    return Number.isNaN(stamp) ? Number.POSITIVE_INFINITY : stamp;
  };
  return [...items].sort(
    (a, b) =>
      band(a) - band(b) ||
      (since(a) === since(b) ? 0 : since(a) < since(b) ? -1 : 1) ||
      (a.content?.number ?? 0) - (b.content?.number ?? 0) ||
      byCodeUnit(a.content?.repository ?? '', b.content?.repository ?? ''),
  );
}

/** Search returns at most 1 000 results for any query; past that a listing cannot be complete. */
export const SEARCH_RESULT_CAP = 1_000;
export const SEARCH_PAGE_SIZE = 100;

const quote = (value: string): string => JSON.stringify(value);

/** One carrier as a search qualifier, or its negation. */
function qualifier(carrier: Carrier, negated: boolean): string {
  if (carrier.kind === 'label') return `${negated ? '-' : ''}label:${quote(carrier.label.name)}`;
  const slug = deriveKey(carrier.field.name);
  if (carrier.kind === 'option') return `${negated ? '-' : ''}field.${slug}:${quote(carrier.option.name)}`;
  return `${negated ? 'no' : 'has'}:field.${slug}`;
}

/** The search text for a search-read plan. */
export function querySearchText(schema: IssueSchema, plan: QueryPlan): string {
  const required = plan.required.map((carriers) => {
    const parts = carriers.map((carrier) => qualifier(carrier, false));
    return parts.length === 1 ? (parts[0] ?? '') : `(${parts.join(' OR ')})`;
  });
  return [
    `project:${schema.organization}/${schema.project.number}`,
    ...required,
    ...plan.excluded.map((carrier) => qualifier(carrier, true)),
  ].join(' ');
}

/** The search request: `$q` and `$after` are variables, so no filter text is ever interpolated. */
export function buildQuerySearch(): string {
  return (
    `query($q: String!, $after: String) { search(type: ISSUE_ADVANCED, query: $q, first: ${SEARCH_PAGE_SIZE}, after: $after) { ` +
    'issueCount pageInfo { hasNextPage endCursor } nodes { __typename ... on Issue { number title url repository { nameWithOwner } ' +
    `${ISSUE_FIELD_VALUE_SELECTION} } ... on PullRequest { number title url repository { nameWithOwner } } } } rateLimit { cost remaining } }`
  );
}

interface SearchReply {
  search?: {
    issueCount?: number;
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } | null;
    nodes?: ((NonNullable<ItemNode['content']> & { issueFieldValues?: { nodes?: (IssueFieldValueNode | null)[] | null } | null }) | null)[] | null;
  } | null;
}

/**
 * Every issue one search text matches, as flat items — the Search-pool read, paged.
 *
 * Shared by `query()`'s search plan and by `set --priority`'s band print (plan step 4.5),
 * which asks for one band by value rather than by role. A search that could not be complete
 * FAILS rather than returning a prefix: a partial listing cannot show an item is absent.
 */
export async function searchIssues({
  context,
  q,
}: {
  context: VerbContext;
  q: string;
}): Promise<{ ok: true; items: FlatItem[] } | Failure> {
  const items: FlatItem[] = [];
  let after: string | null = null;
  for (let page = 0; page * SEARCH_PAGE_SIZE < SEARCH_RESULT_CAP; page += 1) {
    const answered = await runGraphql({
      context,
      query: buildQuerySearch(),
      variables: after === null ? { q } : { q, after },
    });
    if (!answered.ok) return { ok: false, message: [`issues query: the search \`${q}\` failed.`, ...answered.message.slice(1)] };
    const search = (answered.data as SearchReply).search;
    const total = search?.issueCount ?? 0;
    if (total > SEARCH_RESULT_CAP) {
      return {
        ok: false,
        message: [`issues query: \`${q}\` matches ${total} issues; search returns at most ${SEARCH_RESULT_CAP}, so the listing could not be complete.`],
      };
    }
    for (const node of search?.nodes ?? []) {
      if (node === null || node === undefined || typeof node.number !== 'number') continue;
      const item: FlatItem = {
        title: node.title,
        content: { type: node.__typename, number: node.number, title: node.title, url: node.url, repository: node.repository?.nameWithOwner },
      };
      hoistIssueFieldValues({ into: item, nodes: node.issueFieldValues?.nodes });
      items.push(item);
    }
    if (search?.pageInfo?.hasNextPage !== true) return { ok: true, items };
    after = search.pageInfo.endCursor ?? null;
  }
  // The loop ran out of pages with the cursor still pointing at more. The docstring above says
  // an incomplete search FAILS, and returning what was collected would contradict it: the
  // caller cannot tell a prefix from a whole listing, and the band print would rank against
  // one. `issueCount > SEARCH_RESULT_CAP` catches this first in practice; this is the exit
  // that survives a vendor whose `issueCount` disagrees with its own pagination.
  return {
    ok: false,
    message: [
      `issues query: the search \`${q}\` was still paging after ${SEARCH_RESULT_CAP} result(s), so the listing could not be complete.`,
      `  ${items.length} item(s) were read and discarded: a prefix cannot show an item is absent.`,
    ],
  };
}

/**
 * The search that selects one band of the `ordering` field — the band `set --priority` prints.
 *
 * It is a VALUE filter, which is why it is not a `query()` role filter: a band is one option
 * of one field, and `query()` selects by role. Scoped to the board so the population is the
 * same one the old scan enumerated.
 */
export function bandSearchText(schema: IssueSchema, band: string): string {
  const field = orderingField(schema);
  return `project:${schema.organization}/${schema.project.number} field.${deriveKey(field.name)}:${quote(band)}`;
}

/**
 * Select items by role, reading the cheapest surface that can answer. See the file header.
 *
 * A search read's filter is applied by GitHub; a board read's is applied here, over the scan.
 */
export async function query({ context, ...filter }: QueryFilter & { context: VerbContext }): Promise<QueryResult> {
  const planned = planQuery(context.schema, filter);
  if (!planned.ok) return planned;
  const { plan } = planned;

  let selected: FlatItem[];
  if (plan.read === 'search') {
    const read = await searchIssues({ context, q: querySearchText(context.schema, plan) });
    if (!read.ok) return read;
    selected = read.items;
  } else {
    const touched = [...plan.required.flat(), ...plan.excluded];
    // Every declared field is kept on each item: the projection is client-side and free, and a
    // caller applies its own role tests to what `query()` returned (`ready --all`'s grooming gate).
    const scanned = await scanProjectItems({
      context,
      select: {
        fields: context.schema.fields.map((field) => field.name),
        content: [
          'number',
          'title',
          'repository',
          // The board carries no value for a field that lives on the ORGANIZATION, so a scan
          // that did not ask the issue for them would read every one as unset.
          ...(context.schema.fields.some((field) => field.location === 'issue_field') ? ['issueFieldValues'] : []),
          ...(touched.some((carrier) => carrier.kind === 'label') ? ['labels'] : []),
        ],
      },
    });
    if (!scanned.ok) return scanned;
    // A draft issue has no content, and so no repository or number to select it by.
    selected = scanned.items.filter((item) => item.content !== null && matches(item, plan));
  }

  const ordered = filter.sort === 'canonical' ? canonicalOrder(context.schema, selected) : selected;
  return {
    ok: true,
    items: filter.limit === undefined ? ordered : ordered.slice(0, filter.limit),
    matched: ordered.length,
    read: plan.read,
  };
}

/** One selected item as a line: `repo#N  <status>  <band>  title`. */
export function describeQueryItem(schema: IssueSchema, item: FlatItem): string {
  const status = readItemText(item, fieldName(schema, 'status'));
  const band = readItemText(item, orderingField(schema).name);
  const cells = [itemLabel(item), ...(status === undefined ? [] : [status]), ...(band === undefined ? [] : [band])];
  return `${cells.join('  ')}  ${item.content?.title ?? ''}`;
}
