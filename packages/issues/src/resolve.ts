// Name → ID resolution, once per process, with NO CACHE (plan step 1.6).
//
// Project field writes take a resolved field ID *and* a resolved option ID; an issue takes
// a resolved issue-type ID. None is settable by name. `gco-portfolio/scripts/work.mjs` kept
// the project's field snapshot in a gitignored file and re-resolved once on a miss; that
// file was a performance cache for a read that costs ONE GraphQL point for every project
// field, every organization issue field and every issue type together (measured
// 2026-09-15). There is nothing worth caching, and a cache is how a stale option ID
// reaches a write. So: resolve in one request, the first time a process needs it, and a
// miss refuses with the valid set printed.
//
// THE RESOLUTION RIDES A REQUEST THE VERB IS ALREADY MAKING whenever it can: `selection()`
// is an aliased sibling that `fetchProjectItem`, `link` and `capture` append to their own
// query, and `absorb()` reads it back out. `ensure()` issues it on its own only when no such
// request came first.
//
// TWO NAME TRAPS, both handled in `selectField` rather than in prose, and neither
// hypothetical:
//
// - The organisation defines issue fields whose names can collide with the project's own
//   (`Priority` and `Effort` did, until they were deleted).
// - An issue field projected into a project reports `"options": []` there. Resolving a
//   single-select by NAME ALONE would pick whichever came first and write nothing, or write
//   into the wrong vocabulary — so it is resolved by the option it is asked for, and a name
//   two fields could both serve is refused rather than guessed at.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { graphqlString } from './gh.js';

/** This package's own `package.json`, resolved relative to the running module — mirrors
 * `SCHEMA_PATH` in `schema/load.ts`: the installed copy, not the checkout, is what a version
 * skew message needs to name. */
const PACKAGE_JSON_PATH = fileURLToPath(new URL('../package.json', import.meta.url));

let cachedVersion: string | null = null;

/** The installed `@galanov-and-co/issues` version, read once and cached. */
export function installedVersion(): string {
  if (cachedVersion !== null) return cachedVersion;
  try {
    const parsed = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf8')) as { version?: unknown };
    cachedVersion = typeof parsed.version === 'string' ? parsed.version : 'unknown';
  } catch {
    cachedVersion = 'unknown';
  }
  return cachedVersion;
}

export interface SnapshotField {
  id: string;
  name: string;
  dataType?: string;
  options?: Array<{ id: string; name: string }>;
}

export interface Snapshot {
  projectId: string;
  fields: SnapshotField[];
  issueFields: SnapshotField[];
  issueTypes: Array<{ id: string; name: string }>;
}

export type FieldPick =
  | { ok: true; fieldId: string; optionId: string | null }
  | { ok: false; reason: 'no-field' | 'ambiguous' | 'no-option'; valid: string[] };

/** The alias the resolver's selection is sent under, beside a verb's own query. */
export const RESOLVER_ALIAS = 'resolver';

const ISSUE_FIELD_TYPES = [
  'IssueFieldDate',
  'IssueFieldText',
  'IssueFieldNumber',
  'IssueFieldSingleSelect',
  'IssueFieldMultiSelect',
];

/** The resolver's selection: project fields, organization issue fields, issue types. */
export function buildResolverSelection({
  owner,
  projectNumber,
}: {
  owner: string;
  projectNumber: number;
}): string {
  const issueFieldFragments = ISSUE_FIELD_TYPES.map(
    (type) =>
      `... on ${type} { id name dataType${type === 'IssueFieldSingleSelect' ? ' options { id name }' : ''} }`,
  ).join(' ');
  return (
    `${RESOLVER_ALIAS}: organization(login: ${graphqlString(owner)}) { ` +
    `projectV2(number: ${Number(projectNumber)}) { id fields(first: 50) { nodes { __typename ` +
    '... on ProjectV2FieldCommon { id name dataType } ' +
    '... on ProjectV2SingleSelectField { options { id name } } } } } ' +
    `issueFields(first: 50) { nodes { __typename ${issueFieldFragments} } } ` +
    'issueTypes(first: 25) { nodes { id name } } }'
  );
}

interface ResolverReply {
  projectV2?: {
    id?: string;
    fields?: { nodes?: Array<Partial<SnapshotField> | null> | null } | null;
  } | null;
  issueFields?: { nodes?: Array<Partial<SnapshotField> | null> | null } | null;
  issueTypes?: { nodes?: Array<{ id?: string; name?: string } | null> | null } | null;
}

function fieldsOf(nodes: Array<Partial<SnapshotField> | null> | null | undefined): SnapshotField[] {
  return (nodes ?? []).flatMap((node) =>
    typeof node?.id === 'string' && typeof node.name === 'string'
      ? [
          {
            id: node.id,
            name: node.name,
            ...(node.dataType === undefined ? {} : { dataType: node.dataType }),
            ...(node.options === undefined ? {} : { options: node.options }),
          },
        ]
      : [],
  );
}

/**
 * The snapshot a reply carries under the resolver alias, or null when it carries none a
 * write could use — no project id, which is what an unauthenticated token or one without
 * the `project` scope produces.
 */
export function snapshotFrom(data: unknown): Snapshot | null {
  const reply = (data as Record<string, ResolverReply | null | undefined> | null)?.[RESOLVER_ALIAS];
  const projectId = reply?.projectV2?.id;
  if (typeof projectId !== 'string' || projectId.length === 0) return null;
  return {
    projectId,
    fields: fieldsOf(reply?.projectV2?.fields?.nodes),
    issueFields: fieldsOf(reply?.issueFields?.nodes),
    issueTypes: (reply?.issueTypes?.nodes ?? []).flatMap((node) =>
      typeof node?.id === 'string' && typeof node.name === 'string'
        ? [{ id: node.id, name: node.name }]
        : [],
    ),
  };
}

/**
 * Pick a field — and, for a single-select, an option — out of a list of fields.
 *
 * NAME ALONE IS NOT ENOUGH, which is the whole point of this function. See the file header.
 */
export function selectField({
  fields,
  field,
  value,
}: {
  fields: readonly SnapshotField[];
  field: string;
  value?: string;
}): FieldPick {
  const named = fields.filter((candidate) => candidate.name === field);
  if (named.length === 0) {
    return { ok: false, reason: 'no-field', valid: [...new Set(fields.map((f) => f.name))] };
  }

  if (value === undefined) {
    if (named.length > 1) return { ok: false, reason: 'ambiguous', valid: named.map((f) => f.id) };
    return { ok: true, fieldId: named[0]?.id ?? '', optionId: null };
  }

  const matching = named.filter((candidate) =>
    (candidate.options ?? []).some((option) => option.name === value),
  );
  const [picked, second] = matching;
  if (picked !== undefined && second === undefined) {
    return {
      ok: true,
      fieldId: picked.id,
      optionId: picked.options?.find((option) => option.name === value)?.id ?? null,
    };
  }
  if (matching.length > 1) {
    return { ok: false, reason: 'ambiguous', valid: matching.map((f) => f.id) };
  }
  return {
    ok: false,
    reason: 'no-option',
    valid: [...new Set(named.flatMap((f) => (f.options ?? []).map((option) => option.name)))],
  };
}

/**
 * A resolution miss caused by a client whose schema declares the wrong LOCATION for a field
 * the store still has, just on the other surface — gco-devkit#412. `set` used to report this
 * as a plain `no-field` miss ("has not been created yet, or was renamed"), and both halves of
 * that guess were wrong: the field exists, on the surface this client didn't look at. Callers
 * check this BEFORE falling back to `missAdvice`/`issueFieldMissAdvice`, so those two only ever
 * fire once this has come back `null` — i.e. once the field is confirmed absent from BOTH
 * surfaces, not just the one asked.
 *
 * THE TWO DIRECTIONS ARE NOT THE SAME SKEW. A project-field lookup that finds the field as an
 * organization issue field instead means the STORE has already migrated it and this client's
 * schema has not caught up — the client is older, and the fix is to update the package. An
 * issue-field lookup that finds the field as a project field instead means this client's
 * schema already expects a migration the store hasn't been given yet — the client is newer,
 * and the fix is `issues schema apply --apply`, which creates the organization issue field
 * additively. Naming "update the package" in the second case would send a reader to bump a
 * dependency that is already ahead of the store.
 */
function versionSkewMessage({
  field,
  declaredAs,
  actualAs,
  otherSurface,
  remedy,
}: {
  field: string;
  declaredAs: 'project field' | 'organization issue field';
  actualAs: 'project field' | 'organization issue field';
  otherSurface: readonly SnapshotField[];
  /** What to do about it — direction-specific; see the function doc. */
  remedy: { relation: 'older' | 'newer'; action: string };
}): string[] | null {
  if (!otherSurface.some((candidate) => candidate.name === field)) return null;
  const article = (noun: string): string => (/^[aeiou]/i.test(noun) ? 'an' : 'a');
  return [
    `issues: \`${field}\` does not resolve as ${article(declaredAs)} ${declaredAs} — it exists ` +
      `as ${article(actualAs)} ${actualAs} instead.`,
    `  The installed @galanov-and-co/issues client (${installedVersion()}) is ${remedy.relation} ` +
      `than the store: the store carries \`${field}\` as ${article(actualAs)} ${actualAs}, and ` +
      `this client's schema still declares it as ${article(declaredAs)} ${declaredAs}. ` +
      remedy.action,
  ];
}

/** What to do about a resolution miss, which is not the same advice in every case. */
function missAdvice({ field, reason }: { field: string; reason: string }): string {
  if (reason === 'ambiguous') {
    return (
      '  Two fields of that name could serve this write — one is most likely the ' +
      'organisation issue field projected into the project. Rename one.'
    );
  }
  if (reason === 'no-field') {
    return (
      `  The project carries no \`${field}\` field, and it is not an organization issue field ` +
      'either, so this is not a stale-client location skew. Either the project schema has not ' +
      'been created yet, the field was renamed, or it was never declared at all.'
    );
  }
  return (
    `  \`${field}\` has a closed vocabulary — the value above is not in it. If the option ` +
    'genuinely should exist, it belongs in the project schema, not in an ad-hoc write.'
  );
}

/** What to do about an issue-field resolution miss — a different store, so different advice. */
function issueFieldMissAdvice({
  field,
  owner,
  reason,
}: {
  field: string;
  owner: string;
  reason: string;
}): string {
  if (reason === 'ambiguous') {
    return `  The organization defines two issue fields named \`${field}\`. Rename one.`;
  }
  if (reason === 'no-field') {
    return (
      `  The organization ${owner} carries no \`${field}\` issue field, and the project carries ` +
      'no field of that name either, so this is not a stale-client location skew. Create it ' +
      'from the schema with `issues schema apply --apply`, which is additive.'
    );
  }
  return (
    `  \`${field}\` has a closed vocabulary — the value above is not in it. If the option ` +
    'genuinely should exist, it belongs in the issue schema, not in an ad-hoc write.'
  );
}

export type Resolution<T> = ({ ok: true } & T) | { ok: false; message: string[] };

/** The once-per-process holder of the snapshot. */
export class Resolver {
  private snapshot: Snapshot | null = null;

  constructor(
    readonly owner: string,
    readonly projectNumber: number,
  ) {}

  get loaded(): boolean {
    return this.snapshot !== null;
  }

  /** The aliased selection to append to a request, or `''` once resolved. */
  selection(): string {
    return this.loaded
      ? ''
      : buildResolverSelection({ owner: this.owner, projectNumber: this.projectNumber });
  }

  /** Take the snapshot out of a reply, if the reply carries one. */
  absorb(data: unknown): void {
    if (this.loaded) return;
    this.snapshot = snapshotFrom(data);
  }

  /** The message for a resolution request that returned no usable snapshot. */
  unreadable(): string[] {
    return [
      `issues: could not read project ${this.owner}/${this.projectNumber} — ` +
        '`gh` is most likely unauthenticated or lacks the `project` scope.',
      '  Run `gh auth refresh -s project` and try again.',
    ];
  }

  projectId(): Resolution<{ projectId: string }> {
    if (this.snapshot === null) return { ok: false, message: this.unreadable() };
    return { ok: true, projectId: this.snapshot.projectId };
  }

  /** A project field, and for a single-select the option, by name. */
  resolve({
    field,
    value,
  }: {
    field: string;
    value?: string;
  }): Resolution<{ fieldId: string; optionId: string | null; projectId: string }> {
    if (this.snapshot === null) return { ok: false, message: this.unreadable() };
    const picked = selectField({ fields: this.snapshot.fields, field, value });
    if (picked.ok) return { ...picked, projectId: this.snapshot.projectId };

    if (picked.reason === 'no-field') {
      const skew = versionSkewMessage({
        field,
        declaredAs: 'project field',
        actualAs: 'organization issue field',
        otherSurface: this.snapshot.issueFields,
        remedy: { relation: 'older', action: 'Update the installed package.' },
      });
      if (skew !== null) return { ok: false, message: skew };
    }

    const subject = value === undefined ? `field \`${field}\`` : `\`${field}=${value}\``;
    return {
      ok: false,
      message: [
        `issues: ${subject} does not resolve in project ${this.owner}/${this.projectNumber} (${picked.reason}).`,
        `  Valid: ${picked.valid.join(', ') || '(none)'}`,
        missAdvice({ field, reason: picked.reason }),
      ],
    };
  }

  /**
   * An organization ISSUE field, and for a single-select the option, by name.
   *
   * The same `selectField` the project half uses, over the other list — the name traps in the
   * file header run in this direction too: the project may carry a field of the same name (it
   * does, through the migration window), and only the list decides which surface is meant.
   */
  resolveIssueField({
    field,
    value,
  }: {
    field: string;
    value?: string;
  }): Resolution<{ fieldId: string; optionId: string | null }> {
    if (this.snapshot === null) return { ok: false, message: this.unreadable() };
    const picked = selectField({ fields: this.snapshot.issueFields, field, value });
    if (picked.ok) return picked;

    if (picked.reason === 'no-field') {
      const skew = versionSkewMessage({
        field,
        declaredAs: 'organization issue field',
        actualAs: 'project field',
        otherSurface: this.snapshot.fields,
        remedy: {
          relation: 'newer',
          action: 'Run `issues schema apply --apply` to create it — additive, and does not touch the project field.',
        },
      });
      if (skew !== null) return { ok: false, message: skew };
    }

    const subject = value === undefined ? `field \`${field}\`` : `\`${field}=${value}\``;
    return {
      ok: false,
      message: [
        `issues: ${subject} does not resolve as an organization issue field of ${this.owner} (${picked.reason}).`,
        `  Valid: ${picked.valid.join(', ') || '(none)'}`,
        issueFieldMissAdvice({ field, owner: this.owner, reason: picked.reason }),
      ],
    };
  }

  /** An organization issue type, by name. */
  issueType(name: string): Resolution<{ issueTypeId: string }> {
    if (this.snapshot === null) return { ok: false, message: this.unreadable() };
    const found = this.snapshot.issueTypes.find((type) => type.name === name);
    if (found !== undefined) return { ok: true, issueTypeId: found.id };
    return {
      ok: false,
      message: [
        `issues: the issue type \`${name}\` does not resolve in ${this.owner}.`,
        `  Valid: ${this.snapshot.issueTypes.map((type) => type.name).join(', ') || '(none)'}`,
      ],
    };
  }
}
