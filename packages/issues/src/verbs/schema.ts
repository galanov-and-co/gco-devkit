// `issues schema verify` and `issues schema apply` — maintenance and CI commands, invoked as
// `pnpm exec issues schema …`, never given an `issues:*` script (plan, The Command Surface).
//
// EXIT CODES, following `tools/gh-repo-config/apply-main-ruleset.sh`:
//
// | Command | 0 | 1 | 2 |
// |---|---|---|---|
// | `verify` | the store matches | drift, both sides printed | could not run: the schema did not load, `gh` or `git` failed |
// | `verify --pending <ref>` | nothing but the branch's own additions is absent | any other drift | as above |
// | `apply` (dry run) | the plan was printed | — | as above |
// | `apply --apply` | every planned creation landed | nothing was creatable and a refused option add remains | as above, or a creation failed |

import path from 'node:path';

import { flagEnabled } from '../args.js';
import { refuse, type VerbContext } from '../context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, ghSaid, type ExitCode } from '../gh.js';
import { describeAction, executeApply, planApply } from '../schema/apply.js';
import { diffSchema, partitionPending, pendingAdditions, type Finding } from '../schema/diff.js';
import { loadSchema, parseSchema, SCHEMA_PATH, SchemaError } from '../schema/load.js';
import { readLiveStore } from '../schema/read-live.js';
import type { IssueSchema } from '../schema/types.js';

export const SCHEMA_SUBCOMMANDS = ['verify', 'apply'] as const;

/** One finding as a line naming both sides: what the schema declares, what the store has. */
export function describeFinding(finding: Finding): string {
  switch (finding.kind) {
    case 'unresolved':
      return `unresolved: ${finding.surface.replace('_', ' ')} \`${finding.name}\` — schema: declared · live: absent`;
    case 'option_missing':
      return `option_missing: \`${finding.fieldName}\` option \`${finding.optionName}\` — schema: declared · live: absent`;
    case 'option_extra':
      return `option_extra: \`${finding.fieldName}\` option \`${finding.optionName}\` — schema: not declared · live: present`;
    case 'label_missing':
      return `label_missing: ${finding.repository} label \`${finding.labelName}\` — schema: declared (scope: all) · live: absent`;
    case 'undeclared_project_field':
      return `undeclared_project_field: \`${finding.name}\` (${finding.dataType}) — schema: not declared · live: present`;
    case 'undeclared_issue_field':
      return `undeclared_issue_field: \`${finding.name}\` (${finding.dataType}) — schema: not declared · live: present`;
    case 'bot_label_missing':
      return `bot_label_missing: ${finding.repository} label \`${finding.labelName}\` — named by: ${finding.source} · live: absent`;
  }
}

/** The schema this run verifies: `--schema <path>`, or the bundled file. */
function specOf(context: VerbContext): { ok: true; spec: IssueSchema; path: string } | { ok: false; code: ExitCode } {
  const flag = context.flags['schema'];
  if (flag !== undefined && typeof flag !== 'string') {
    return { ok: false, code: refuse({ log: context.log, lines: ['issues schema: --schema needs a path.'] }) };
  }
  const file = flag === undefined ? SCHEMA_PATH : path.resolve(context.cwd, flag);
  try {
    return { ok: true, spec: flag === undefined ? context.schema : loadSchema({ path: file }), path: file };
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    context.log(error.message);
    return { ok: false, code: EXIT_CANNOT_RUN };
  }
}

/** The schema at `<ref>`, read with `git show <ref>:./<file>` beside the verified file. */
async function baseSchema({
  context,
  ref,
  file,
}: {
  context: VerbContext;
  ref: string;
  file: string;
}): Promise<{ ok: true; base: IssueSchema } | { ok: false }> {
  const spec = `${ref}:./${path.basename(file)}`;
  const shown = await context.git({ args: ['show', spec], cwd: path.dirname(file) });
  if (shown.code !== 0 || shown.spawnError !== null) {
    context.log(`issues schema verify: could not read the base schema \`${spec}\`.`);
    for (const line of ghSaid(shown)) context.log(line.replace('`gh`', '`git`'));
    return { ok: false };
  }
  try {
    return { ok: true, base: parseSchema({ text: shown.stdout, source: spec }) };
  } catch (error) {
    if (!(error instanceof SchemaError)) throw error;
    context.log(error.message);
    return { ok: false };
  }
}

async function verify(context: VerbContext): Promise<ExitCode> {
  const { log, flags } = context;
  if (flags['apply'] !== undefined) {
    return refuse({ log, lines: ['issues schema verify: --apply belongs to `schema apply`; verify never writes.'] });
  }
  const pending = flags['pending'];
  if (pending !== undefined && (typeof pending !== 'string' || pending.length === 0)) {
    return refuse({ log, lines: ['issues schema verify: --pending needs the base ref, e.g. --pending origin/main.'] });
  }

  const loaded = specOf(context);
  if (!loaded.ok) return loaded.code;
  const { spec } = loaded;

  let additions: ReturnType<typeof pendingAdditions> | null = null;
  if (typeof pending === 'string') {
    const base = await baseSchema({ context, ref: pending, file: loaded.path });
    if (!base.ok) return EXIT_CANNOT_RUN;
    additions = pendingAdditions({ base: base.base, branch: spec });
  }

  const read = await readLiveStore({ context, schema: spec });
  if (!read.ok) {
    for (const line of read.message) log(line);
    return EXIT_CANNOT_RUN;
  }
  const findings = diffSchema(spec, read.live);
  const { drift, tolerated } =
    additions === null ? { drift: findings, tolerated: [] as Finding[] } : partitionPending({ findings, additions });

  log(
    `issues schema verify: ${spec.organization}, project ${spec.project.number}, ` +
      `${read.live.repositories.length} repositories (isArchived: false)` +
      (additions === null ? '' : ` — pending against ${String(pending)}`),
  );
  for (const note of read.live.notes) log(`  note: ${note}`);
  for (const finding of tolerated) log(`  pending (this branch adds it): ${describeFinding(finding)}`);
  if (drift.length === 0) {
    log('  match — the store is what the schema declares.');
    return EXIT_OK;
  }
  log(`  drift — ${drift.length} finding(s):`);
  for (const finding of drift) log(`    ${describeFinding(finding)}`);
  return EXIT_REFUSED;
}

async function apply(context: VerbContext): Promise<ExitCode> {
  const { log, flags } = context;
  if (flags['pending'] !== undefined) {
    return refuse({ log, lines: ['issues schema apply: --pending belongs to `schema verify`; apply closes strict drift only.'] });
  }
  const acting = flags['apply'] !== undefined && flagEnabled(flags['apply']);

  const loaded = specOf(context);
  if (!loaded.ok) return loaded.code;
  const { spec } = loaded;

  const read = await readLiveStore({ context, schema: spec });
  if (!read.ok) {
    for (const line of read.message) log(line);
    return EXIT_CANNOT_RUN;
  }
  const plan = planApply({ spec, live: read.live, findings: diffSchema(spec, read.live) });

  log(`issues schema apply: ${acting ? 'APPLYING' : 'dry run — nothing is written; pass --apply to act'}`);
  for (const note of read.live.notes) log(`  note: ${note}`);
  log(`  ${plan.actions.length} creation(s):`);
  for (const action of plan.actions) log(`    ${describeAction(action)}`);
  if (plan.refused.length > 0) {
    log(`  ${plan.refused.length} refused:`);
    for (const line of plan.refused) log(`    ${line}`);
  }
  if (plan.reported.length > 0) {
    log(`  ${plan.reported.length} reported, never changed:`);
    for (const line of plan.reported) log(`    ${line}`);
  }

  if (!acting) return EXIT_OK;
  if (plan.actions.length === 0) {
    log(plan.refused.length > 0 ? '  Nothing apply may create; the refused additions remain.' : '  Nothing to create.');
    return plan.refused.length > 0 ? EXIT_REFUSED : EXIT_OK;
  }

  const result = await executeApply({ context, actions: plan.actions });
  for (const action of result.landed) log(`  done: ${describeAction(action)}`);
  if (result.failed.length === 0) return EXIT_OK;
  for (const { action, reason } of result.failed) log(`  FAILED: ${describeAction(action)} — ${reason}`);
  const unsent = plan.actions.length - result.landed.length - result.failed.length;
  log(`  ${result.landed.length} of ${plan.actions.length} landed; ${unsent} not sent. Re-run — apply skips what exists.`);
  return EXIT_CANNOT_RUN;
}

/** `issues schema <verify|apply>`. */
export async function schema(context: VerbContext): Promise<ExitCode> {
  const [subcommand, ...rest] = context.positionals;
  if (subcommand === undefined || !(SCHEMA_SUBCOMMANDS as readonly string[]).includes(subcommand) || rest.length > 0) {
    return refuse({
      log: context.log,
      lines: [
        subcommand === undefined
          ? 'issues schema: name a subcommand — verify or apply.'
          : `issues schema: unrecognised argument(s): ${[subcommand, ...rest].join(' ')}`,
        '  issues schema verify [--schema <path>] [--pending <base-ref>]',
        '  issues schema apply  [--schema <path>] [--apply]',
      ],
    });
  }
  return subcommand === 'verify' ? verify(context) : apply(context);
}
