// The verb surface: which verbs exist, which flags each accepts, and the usage text.

import { choiceList, fieldOptions } from './schema/vocabulary.js';
import type { IssueSchema } from './schema/types.js';

/**
 * The ITEM VERBS — the commands a person or an agent runs against work items, and exactly
 * the set a consumer repository carries as `issues:*` scripts (plan.md, The Command
 * Surface). `install-scripts` writes one script per entry; `create-gco-app` generates its
 * template block from this list. `list` joined it in Phase 2, as the tenth.
 */
export const ITEM_VERBS = [
  'capture',
  'set',
  'park',
  'reject',
  'ready',
  'start',
  'log',
  'add',
  'link',
  'list',
] as const;

export type ItemVerb = (typeof ITEM_VERBS)[number];

/**
 * The verbs that WRITE to the store — what a schema's `written_by`, `applied_by` and
 * `removed_by` may name. `list` only reads, and the maintenance verbs write the schema's
 * objects or a `package.json`, never an issue's value, so none of them is a writer.
 */
export const WRITER_VERBS = ['capture', 'set', 'park', 'reject', 'ready', 'start', 'log', 'add', 'link'] as const satisfies readonly ItemVerb[];

/** Maintenance verbs: invoked as `pnpm exec issues …`, never given a script. */
export const MAINTENANCE_VERBS = ['install-scripts', 'schema'] as const;

export type Verb = ItemVerb | (typeof MAINTENANCE_VERBS)[number];

/** Flags every verb accepts. */
export const GLOBAL_FLAGS = ['verbose', 'help'] as const;

/** Which flags each verb accepts. An unknown one is refused, never ignored. */
export const VERB_FLAGS: Record<Verb, readonly string[]> = {
  capture: ['repo', 'title', 'body', 'type', 'force', 'priority', 'incident'],
  set: ['issue', 'priority', 'effort', 'rationale', 'status', 'escalate', 'resolve'],
  park: ['issue', 'rationale'],
  reject: ['issue', 'rationale'],
  start: ['issue'],
  ready: ['issue', 'all', 'limit'],
  log: ['issue', 'message'],
  add: ['issue'],
  link: ['issue', 'parent'],
  list: ['role', 'not', 'limit'],
  'install-scripts': ['check'],
  schema: ['schema', 'pending', 'apply'],
};

/**
 * Flags this package does not accept, each with ITS OWN destination.
 *
 * The generic `unrecognised argument(s)` line reads as a typo, which is the wrong story for
 * a flag that worked against a project field that has since been deleted:
 *
 * - `--initiative` moves to `issues:link`, which hangs the issue under its parent.
 * - `--facet` moves to the `Facets Affected:` plan header, which the field never fed.
 * - `--kind` moves NOWHERE. The `Engineering`/`Product` split was closed deliberately.
 */
export const REMOVED_FLAGS: Record<string, string> = {
  initiative: '`pnpm issues:link --issue <ref> --parent <ref>` hangs it under its parent.',
  facet: 'the `Facets Affected:` header of the plan — filled in by hand, never from a field.',
  kind: 'nowhere. Product work that needs its own cut gets its own project, not a field.',
};

/** The removed-flag half of the stray-flag refusal, or nothing when no stray names one. */
export function removedFlagAdvice(strays: readonly string[]): string[] {
  const named = strays
    .map((stray) => stray.replace(/^--/, ''))
    .filter((flag) => Object.hasOwn(REMOVED_FLAGS, flag));
  if (named.length === 0) return [];
  const width = Math.max(...named.map((flag) => flag.length + 2));
  return [
    '  Removed with the project field it wrote. Where that goes now:',
    '',
    `  ${'FLAG'.padEnd(width)}  GOES TO`,
    ...named.map((flag) => `  ${`--${flag}`.padEnd(width)}  ${REMOVED_FLAGS[flag]}`),
    '',
  ];
}

/**
 * The usage text, with every value list rendered from the loaded schema — a display rename is
 * a schema edit, never a change here (D14).
 */
export function usage(schema: IssueSchema): string {
  const types = choiceList(schema.issueTypes);
  const priority = choiceList(fieldOptions(schema, 'priority'));
  const effort = choiceList(fieldOptions(schema, 'effort'));
  return [
    'Usage: issues <verb> [options] [--verbose]',
    '',
    `  capture          --repo <name> --title <t> [--body <b>] [--type ${types}] [--force]`,
    `                   [--priority ${priority} --incident]`,
    `  set              --issue <ref> [--priority ${priority} --rationale <r>] [--effort ${effort}]`,
    '                   [--escalate | --resolve]',
    '  park             --issue <ref> --rationale <r>',
    '  reject           --issue <ref> --rationale <r>',
    '  ready            --issue <ref> | --all [--limit N]',
    '  start            --issue <ref>',
    '  log              --issue <ref> --message <m>',
    '  add              --issue <ref>',
    '  link             --issue <ref> --parent <ref>',
    '  list             --role <role>[,<role>] [--not <role>[,<role>]] [--limit N]',
    '  install-scripts  [--check]',
    '  schema verify    [--schema <path>] [--pending <base-ref>]',
    '  schema apply     [--schema <path>] [--apply]',
    '',
    '  <ref> is owner/repo#N, repo#N, or an issue URL.',
    '  --verbose prints the GraphQL points the run spent and what is left this hour.',
    '  Exit codes: 0 did it · 1 refused · 2 could not run.',
  ].join('\n');
}
