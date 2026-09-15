// `@galanov-and-co/issues` — the library surface. The `issues` binary (`./cli.ts`) is a thin
// argument parser over these same functions, so a consumer that imports them does exactly
// what the command line does.

export { citesIssue, dedupeMatches, flagEnabled, parseArgs, parseIssueRef, renderCaptureBody } from './args.js';
export type { Flags, IssueRef, ParsedArgs } from './args.js';
export {
  allowance,
  BUDGETS,
  CostLedger,
  MEASUREMENTS,
  poolOf,
  POOLS,
  SCAN_FLOOR_POINTS,
} from './budgets.js';
export type { BudgetedVerb, CostEntry, Pool, VerbBudget } from './budgets.js';
export { main, runCli, VERBS } from './cli.js';
export type { MainOptions } from './cli.js';
export { RATIONALE_MARKER } from './constants.js';
export { createVerbContext, runGraphql } from './context.js';
export type { GraphqlError, GraphqlReply, Logger, VerbContext, VerbContextOptions } from './context.js';
export { canonicalOrder, carriersOf, carriesRole, planQuery, query, querySearchText } from './query.js';
export type { Carrier, QueryFilter, QueryPlan, QueryRead, QueryResult } from './query.js';
// Plan steps 4.9 and 4.10: one-off migration machinery, exported so the operator's run is the
// tested code rather than a script written on the day.
export {
  buildCopyWrites,
  compareToDump,
  COPY_BATCH_SIZE,
  COPY_FLOOR_POINTS,
  COPY_PAUSE_MS,
  copyValues,
  dryRunLines,
  dumpValueCount,
  normaliseDate,
  parseDump,
  RESOLVE_BATCH_SIZE,
  readBackReport,
  resolveIssueIds,
  rowFromItem,
  type CopyFields,
  type CopyReport,
  type CopyWrite,
  type Discrepancy,
  type Dump,
  type DumpRow,
  type ResolvedIssue,
} from './migrate.js';

export { Resolver } from './resolve.js';
export { deriveKey, KEY_PATTERN } from './schema/key.js';
export { diffPending, diffSchema, FINDING_KINDS, partitionPending, pendingAdditions, pendingRemovals } from './schema/diff.js';
export type { Finding, FindingKind, LiveStore, PendingAdditions } from './schema/diff.js';
export { JSON_SCHEMA_PATH, loadSchema, parseSchema, SCHEMA_PATH, SchemaError } from './schema/load.js';
export type { SchemaChecks } from './schema/load.js';
export { planApply } from './schema/apply.js';
export { readLiveStore } from './schema/read-live.js';
export { CODE_KEYS, ROLES } from './schema/types.js';
export type { FieldKey, IssueSchema, Role, SchemaField, SchemaIssueType, SchemaLabel, SchemaOption } from './schema/types.js';
export { bothForms, choiceList, resolveChoice, schemaEnums } from './schema/vocabulary.js';
export type { Choice, SchemaEnums } from './schema/vocabulary.js';
export { schema } from './verbs/schema.js';
export type { Snapshot, SnapshotField } from './resolve.js';
export { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, runGh } from './gh.js';
export type { ExitCode, GhResult, GhRunner } from './gh.js';
export { GLOBAL_FLAGS, ITEM_VERBS, MAINTENANCE_VERBS, usage, VERB_FLAGS, WRITER_VERBS } from './usage.js';
export type { ItemVerb, Verb } from './usage.js';
export { add } from './verbs/add.js';
export { capture } from './verbs/capture.js';
export { park, reject } from './verbs/groom.js';
export { installScripts, planInstall, scriptBlock } from './verbs/install-scripts.js';
export type { PlannedInstall, ScriptChange } from './verbs/install-scripts.js';
export { link } from './verbs/link.js';
export { list, LIST_DEFAULT_LIMIT } from './verbs/list.js';
export { log } from './verbs/log.js';
export { ready, READY_ALL_DEFAULT_LIMIT } from './verbs/ready.js';
export { set } from './verbs/set.js';
export { start } from './verbs/start.js';
