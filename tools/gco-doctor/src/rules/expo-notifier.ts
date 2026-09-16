import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Rule, RuleResult } from '../types.js';

/**
 * expo-notifier — H1, the offline half of the adoptable-SDK notifier's heartbeat.
 *
 * THE RULE: a repository whose pnpm workspace declares a NAMED catalog containing an
 * `expo` key MUST carry a workflow with a `schedule:` trigger that calls
 * `gco-mobile-expo-adoptable.yml@v1`.
 *
 * WHY A CONFORMANCE RULE RATHER THAN A HEARTBEAT SIGNAL. Two claims were deleted from
 * the notifier's design outright: that the sticky issue's open/closed state is the
 * heartbeat, and that its last-updated time is. "Absent or closed" is SIMULTANEOUSLY the
 * healthy steady state, the never-installed state, the schedule-stopped state and the
 * just-snoozed state — four states behind one signal, which is not a signal.
 * `$GITHUB_STEP_SUMMARY` is per-run and expires with retention: a log line, not a
 * heartbeat.
 *
 * So liveness is split. This rule (H1) answers *does the scheduled caller exist* — it is
 * offline, needs zero network, reads two extra files in a check that already walks the
 * tree, and its job is a REQUIRED check, so deleting or un-scheduling the notifier
 * cannot merge. The notifier's own skipped-run detection (H2) answers *did the scheduler
 * actually fire*. The residual — a schedule that stopped and never resumed, through
 * disabled Actions or a metered spend cap — is H3, deferred with its full reasoning as
 * `galanov-and-co/gco-devkit#300`. It is deferred, not dropped: it would make a
 * currently-offline required check network-dependent, would need `actions: read` on
 * every `gco-doctor` caller portfolio-wide, and would have to fail OPEN on API errors,
 * because reddening every pull request in the portfolio during a GitHub incident is an
 * outage rather than a control.
 *
 * WHAT TRIGGERS IT, AND WHY THAT AND NOT A COMPONENT TYPE. The subject is the CATALOG,
 * not the app: the notifier reads a workspace-level catalog, and a repository can carry
 * an Expo-pinning catalog with the mobile component declared under any path. Keying on
 * the `expo` key inside a named catalog is what makes the rule track the thing that can
 * actually go stale.
 *
 * DEPENDENCY-FREE PARSING, ON PURPOSE. `gco-doctor` declares exactly one runtime
 * dependency (`smol-toml`) and adding a YAML parser to it for a key-presence question
 * would be a poor trade. Both scans below answer deliberately WEAK questions — "does any
 * named catalog declare an `expo` key" and "does any workflow both schedule and call the
 * notifier" — which a block-aware line walk answers correctly. The pin itself is never
 * read here; that is the notifier's job, and it has a full fail-closed reader for it.
 */

/** The reusable whose scheduled caller this rule requires. */
const REUSABLE = 'gco-mobile-expo-adoptable.yml';

/** Blank, or a comment — invisible to the block structure. */
function isSkippable(line: string): boolean {
  const trimmed = line.trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function indentOf(line: string): number {
  return /^ */.exec(line)?.[0]?.length ?? 0;
}

/** The bare key of a `key: value` line, unquoted. `null` when the line is not one. */
function keyOf(line: string): string | null {
  const match = /^(?:'([^']*)'|"([^"]*)"|([^:'"#][^:]*?))\s*:/.exec(line.trim());
  if (!match) return null;
  return (match[1] ?? match[2] ?? match[3] ?? '').trim();
}

/**
 * The named catalogs that declare an `expo` key, with the line each is declared on.
 *
 * Block style only. A flow-style `catalogs: { … }` is reported as NOT declaring one —
 * and that is the correct direction for a rule whose failure mode is a false ERROR on a
 * repository that has done nothing wrong. A repository writing its catalogs in flow
 * style would not be reading its pin with the notifier either, since the notifier's own
 * reader refuses that shape loudly.
 */
export function expoBearingCatalogs(text: string): Array<{ name: string; line: number }> {
  const lines = text.split('\n');
  const start = lines.findIndex(
    (line) => !isSkippable(line) && indentOf(line) === 0 && keyOf(line) === 'catalogs',
  );
  if (start === -1) return [];

  const found: Array<{ name: string; line: number }> = [];
  let catalogIndent = -1;
  let current: { name: string; line: number; indent: number } | null = null;

  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (isSkippable(line)) continue;
    const indent = indentOf(line);
    if (indent === 0) break;

    if (catalogIndent === -1) catalogIndent = indent;

    if (indent === catalogIndent) {
      const name = keyOf(line);
      current = name === null ? null : { name, line: i + 1, indent };
      continue;
    }
    if (current !== null && indent > current.indent && keyOf(line) === 'expo') {
      found.push({ name: current.name, line: current.line });
      current = null;
    }
  }
  return found;
}

/**
 * Does this workflow BOTH declare a `schedule:` trigger AND call the notifier?
 *
 * Both halves are required and neither implies the other: a `workflow_dispatch`-only
 * caller exists but never fires, and a scheduled workflow that calls something else is
 * not this. The `uses:` reference is matched on the reusable's filename rather than the
 * whole `owner/repo/...@ref` string so that a fork or a pinned SHA still counts — the
 * rule asks whether the notifier is scheduled, not which ref it is pinned to.
 */
export function schedulesTheNotifier(text: string): boolean {
  const lines = text.split('\n').filter((line) => !line.trim().startsWith('#'));
  const scheduled = lines.some((line) => /^\s*schedule\s*:/.test(line));
  const calls = lines.some((line) => /^\s*uses\s*:.*\/.*/.test(line) && line.includes(REUSABLE));
  return scheduled && calls;
}

async function workflowFiles(projectRoot: string): Promise<string[]> {
  const dir = path.join(projectRoot, '.github', 'workflows');
  try {
    return (await readdir(dir))
      .filter((file) => /\.ya?ml$/.test(file))
      .map((file) => path.join(dir, file));
  } catch {
    return [];
  }
}

export const expoNotifierRule: Rule = {
  name: 'expo-notifier',
  async run(projectRoot): Promise<RuleResult[]> {
    const workspaceFile = path.join(projectRoot, 'pnpm-workspace.yaml');
    let text: string;
    try {
      text = await readFile(workspaceFile, 'utf-8');
    } catch {
      // No pnpm workspace at all — a Go-only repository, or one that is not a pnpm
      // monorepo. There is no catalog, so there is nothing this rule can require.
      return [];
    }

    const bearing = expoBearingCatalogs(text);
    if (bearing.length === 0) return [];

    for (const file of await workflowFiles(projectRoot)) {
      if (schedulesTheNotifier(await readFile(file, 'utf-8'))) return [];
    }

    return bearing.map(({ name, line }) => ({
      resource: 'project',
      file: 'pnpm-workspace.yaml',
      line,
      severity: 'error' as const,
      message:
        `\`catalogs.${name}\` pins \`expo\`, but no workflow schedules the adoptable-SDK ` +
        'notifier. A gated Expo pin with no notifier is a pin nothing will ever report as ' +
        'stale: offline expo-doctor grades the pin against itself, and the shared Renovate ' +
        'preset disables the frozen catalog in every consuming repository.',
      action:
        `Add \`.github/workflows/expo-adoptable.yml\` calling \`${REUSABLE}@v1\` on a daily ` +
        '`schedule:` plus `workflow_dispatch`, declaring `permissions: contents: read, ' +
        'issues: write, actions: read`. No label has to be created first — the notifier ' +
        'identifies its notice by a marker in the body and applies no label at all.',
    }));
  },
};
