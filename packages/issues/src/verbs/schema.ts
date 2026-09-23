// `issues schema verify` and `issues schema apply` — maintenance and CI commands, invoked as
// `pnpm exec issues schema …`, never given an `issues:*` script (plan, The Command Surface).
//
// EXIT CODES, following `tools/gh-repo-config/apply-main-ruleset.sh`:
//
// | Command | 0 | 1 | 2 |
// |---|---|---|---|
// | `verify` | the store matches, and no item's Status contradicts its issue | drift, both sides printed, or a status-drift line | could not run: the schema did not load, `gh` or `git` failed, a listing was partial, or a drifted item's history could not be read |
// | `verify --pending <ref>` | nothing but the branch's own additions and relocations is absent, and no removal is still live; status drift is printed and tolerated | any other drift | as above |
// | `apply` (dry run) | the plan was printed, and it closes every finding | the plan leaves a refused or reported finding | as above |
// | `apply --apply` | every planned creation landed, and nothing was refused or reported | every planned creation landed, but a refused or reported finding remains | as above, or a creation failed |
//
// STATUS DRIFT IS TOLERATED UNDER `--pending` ONLY: a pull request can neither cause nor fix
// an item's Status, so failing it there would block unrelated work. Workflow drift is store
// drift like any other and is never tolerated for being on a pull request.

import path from 'node:path';

import { flagEnabled } from '../args.js';
import { failLoud, refuse, type VerbContext } from '../context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, ghSaid, type ExitCode } from '../gh.js';
import { describeAction, executeApply, planApply } from '../schema/apply.js';
import { diffPending, diffSchema, type Finding } from '../schema/diff.js';
import { loadSchema, parseSchema, SCHEMA_PATH, SchemaError } from '../schema/load.js';
import { readLiveStore } from '../schema/read-live.js';
import { readStatusDrift } from '../schema/status-drift.js';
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
    case 'option_description_mismatch':
      return (
        `option_description_mismatch: \`${finding.fieldName}\` option \`${finding.optionName}\` — ` +
        `schema: ${JSON.stringify(finding.expected)} · live: ${finding.actual === null ? 'absent' : JSON.stringify(finding.actual)}`
      );
    case 'label_missing':
      return `label_missing: ${finding.repository} label \`${finding.labelName}\` — schema: declared (scope: all) · live: absent`;
    case 'undeclared_project_field':
      return `undeclared_project_field: \`${finding.name}\` (${finding.dataType}) — schema: not declared · live: present`;
    case 'undeclared_issue_field':
      return `undeclared_issue_field: \`${finding.name}\` (${finding.dataType}) — schema: not declared · live: present`;
    case 'bot_label_missing':
      return `bot_label_missing: ${finding.repository} label \`${finding.labelName}\` — named by: ${finding.source} · live: absent`;
    case 'workflow_enabled_mismatch':
      return (
        `workflow_enabled_mismatch: project workflow \`${finding.name}\` — ` +
        `schema: enabled: ${finding.expected} · live: enabled: ${finding.actual}`
      );
    case 'workflow_missing':
      return `workflow_missing: project workflow \`${finding.name}\` — schema: declared (enabled: ${finding.expected}) · live: absent`;
    case 'workflow_undeclared':
      return `workflow_undeclared: project workflow \`${finding.name}\` (enabled: ${finding.enabled}) — schema: not declared · live: present`;
    case 'workflow_duplicate':
      return `workflow_duplicate: project workflow \`${finding.name}\` — schema: declared once · live: listed ${finding.count} times`;
    case 'removed':
      return (
        `removed: ${finding.surface.replace('_', ' ')} \`${finding.name}\` — base: declared · branch: not declared · live: present` +
        (finding.repositories === undefined ? '' : ` in ${finding.repositories.join(', ')}`)
      );
    case 'key_changed':
      return (
        `key_changed: ${finding.surface.replace('_', ' ')} \`${finding.name}\` — key changed from \`${finding.fromKey}\` ` +
        `to \`${finding.toKey}\` — base: declared · branch: declared, different key · live: present`
      );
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
    // The base is checked against the JSON Schema and the key rules only. The branch's code-level checks —
    // writer completeness, the keys and picks its verbs read — describe the BRANCH's code, and
    // a base written for the code it shipped with must still load when the branch changes it.
    return { ok: true, base: parseSchema({ text: shown.stdout, source: spec, checks: 'data' }) };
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

  let base: IssueSchema | null = null;
  if (typeof pending === 'string') {
    const read = await baseSchema({ context, ref: pending, file: loaded.path });
    if (!read.ok) return EXIT_CANNOT_RUN;
    base = read.base;
  }

  const read = await readLiveStore({ context, schema: spec });
  if (!read.ok) {
    for (const line of read.message) log(line);
    return EXIT_CANNOT_RUN;
  }
  const { drift, tolerated } =
    base === null
      ? { drift: diffSchema(spec, read.live), tolerated: [] as Finding[] }
      : diffPending({ base, branch: spec, live: read.live });

  log(
    `issues schema verify: ${spec.organization}, project ${spec.project.number}, ` +
      `${read.live.repositories.length} repositories (isArchived: false)` +
      (base === null ? '' : ` — pending against ${String(pending)}`),
  );
  for (const note of read.live.notes) log(`  note: ${note}`);
  for (const finding of tolerated) log(`  pending (this branch adds or moves it): ${describeFinding(finding)}`);
  if (drift.length === 0) {
    log('  match — the store is what the schema declares.');
  } else {
    log(`  drift — ${drift.length} finding(s):`);
    for (const finding of drift) log(`    ${describeFinding(finding)}`);
  }

  const status = await readStatusDrift({ context, schema: spec });
  if (!status.ok) {
    for (const line of status.message) log(line);
    return EXIT_CANNOT_RUN;
  }
  const { report } = status;
  log(
    `  status: ${report.checked} issue item(s) checked, ${report.drifted.length} drifted; ` +
      `${report.openWithoutStatus} open with no status (not drift); ${report.skipped} pull request or draft item(s) skipped.`,
  );
  for (const line of status.lines) log(`    ${line}`);
  if (base !== null && report.drifted.length > 0) {
    log('  status drift is reported, not failed, under --pending: a pull request can neither cause nor fix it.');
  }

  if (drift.length > 0) return EXIT_REFUSED;
  return base === null && report.drifted.length > 0 ? EXIT_REFUSED : EXIT_OK;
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

  // Anything apply did not change is still drift, so it is never a clean exit — in the dry run
  // or after creations ran.
  const unchanged = plan.refused.length + plan.reported.length;
  const outcome = (): ExitCode => {
    if (unchanged === 0) return EXIT_OK;
    log(`  ${unchanged} finding(s) apply did not change remain — exit 1; see the refused and reported lines above.`);
    return EXIT_REFUSED;
  };
  if (!acting) return outcome();
  if (plan.actions.length === 0) {
    log('  Nothing to create.');
    return outcome();
  }

  const result = await executeApply({ context, actions: plan.actions });
  const written = result.landed.map(describeAction);
  if (result.failed.length > 0) {
    const unsent = plan.actions.length - result.landed.length - result.failed.length;
    return failLoud({
      log,
      message: [
        ...result.failed.map(({ action, reason }) => `  FAILED: ${describeAction(action)} — ${reason}`),
        `  ${result.landed.length} of ${plan.actions.length} landed; ${unsent} not sent. Re-run — apply skips what exists.`,
      ],
      item: plan.actions.filter((action) => !result.landed.includes(action)).map(describeAction),
      written,
      subject: 'creation',
    });
  }
  for (const line of written) log(`  done: ${line}`);
  return outcome();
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
