/**
 * What a mode switch may do to the project's Cloudflare Worker names.
 *
 * `wrangler.toml` holds the deploy targets: the top-level `name` and one name
 * per `[env.<name>]`. Step 5 of the switch rewrites that file from the mode's
 * template, so without a check a name the project pinned is silently replaced
 * and the next deploy creates new Workers while the old ones keep serving.
 * `switch-frontend-mode.ts` therefore compares the names before step 1 and
 * refuses a change unless `--retarget-workers` is passed.
 *
 * This module is the dependency-free half of that check: argument parsing,
 * the name diff and every message the check prints. It does no I/O, so
 * devkit's own test run covers it. The wrangler-backed reader lives in
 * `wrangler-worker-names.ts`.
 */

export type Mode = 'static' | 'ssr';

/** The Worker names one `wrangler.toml` deploys to. `undefined` = no name. */
export interface WorkerNames {
  readonly topLevel: string | undefined;
  /** Every `env` key the file declares itself, in file order. */
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** One deploy target whose Worker name the switch would change. */
export interface WorkerNameChange {
  /** `top-level` or `[env.<name>]`. */
  readonly target: string;
  readonly current: string;
  /** `undefined` when the next file no longer declares the target. */
  readonly next: string | undefined;
}

/** A refusal: printed as it is, without the `Mode switch failed:` prefix. */
export class SwitchRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SwitchRefusedError';
  }
}

const RETARGET_FLAG = '--retarget-workers';
const TEMPLATE_DIR = 'src/config/templates';
const NOTHING_CHANGED = 'Nothing was changed.';

/**
 * Validates that the given argument is a supported mode.
 * Returns the mode if valid, or throws an error with a usage message.
 */
export function parseMode(arg: string | undefined): Mode {
  if (arg === 'static' || arg === 'ssr') {
    return arg;
  }
  throw new Error(
    `Invalid mode: ${String(arg)}. Expected 'static' or 'ssr'.\nUsage: tsx scripts/switch-frontend-mode.ts <static|ssr>`,
  );
}

/** Parses the switch's arguments: one mode and, optionally, `--retarget-workers`. */
export function parseSwitchArgs(argv: readonly string[]): {
  mode: Mode;
  retargetWorkers: boolean;
} {
  let modeArg: string | undefined;
  let retargetWorkers = false;
  for (const arg of argv) {
    if (arg === '--') {
      // `pnpm mode:ssr -- --retarget-workers` passes the separator through.
      continue;
    }
    if (arg === RETARGET_FLAG) {
      retargetWorkers = true;
    } else if (modeArg === undefined && !arg.startsWith('--')) {
      modeArg = arg;
    } else {
      throw new Error(
        `Unknown argument: ${arg}\nUsage: tsx scripts/switch-frontend-mode.ts <static|ssr> [${RETARGET_FLAG}]`,
      );
    }
  }
  return { mode: parseMode(modeArg), retargetWorkers };
}

/**
 * Returns the rendered wrangler template filename for the given mode. The
 * scaffold source is `.toml.eta`, but Eta removes that suffix before the mode
 * script reads it. Both modes generate a wrangler.toml; only the template shape
 * differs.
 * Static mode: thin locale-router Worker (`main`) + assets config.
 * SSR mode:    Astro Worker entrypoint (`main`) + assets config.
 */
export function wranglerTemplateFilename(mode: Mode): string {
  return mode === 'static' ? 'wrangler.static.template.toml' : 'wrangler.template.toml';
}

/**
 * Every target whose current name is a string and differs from its next name.
 * A target the current file does not name is never listed: nothing is
 * deployed under it, so nothing is retargeted.
 */
export function diffWorkerNames(current: WorkerNames, next: WorkerNames): WorkerNameChange[] {
  const changes: WorkerNameChange[] = [];
  if (current.topLevel !== undefined && current.topLevel !== next.topLevel) {
    changes.push({ target: 'top-level', current: current.topLevel, next: next.topLevel });
  }
  for (const [env, name] of Object.entries(current.env)) {
    const nextName = next.env[env];
    if (name !== undefined && name !== nextName) {
      changes.push({ target: `[env.${env}]`, current: name, next: nextName });
    }
  }
  return changes;
}

/**
 * The `vars` keys a file declares itself, by table: `top-level` for `[vars]`, `[env.<name>]` for
 * `[env.<name>.vars]`. `vars` is not inherited, so each table is its own.
 */
export type VarKeys = Readonly<Record<string, readonly string[]>>;

/** One `vars` key the current file declares and the next one does not. */
export interface LostVar {
  readonly table: string;
  readonly key: string;
}

/** Every `vars` key, table by table, that the current file has and the next file lacks. */
export function diffVarKeys(current: VarKeys, next: VarKeys): LostVar[] {
  const lost: LostVar[] = [];
  for (const [table, keys] of Object.entries(current)) {
    const kept = new Set(next[table] ?? []);
    for (const key of keys) if (!kept.has(key)) lost.push({ table, key });
  }
  return lost;
}

/**
 * One warning per lost key. A warning, not a refusal: the template cannot know a product's values, so the switch
 * names what the product must add to its own template.
 */
export function formatLostVars(mode: Mode, lost: readonly LostVar[]): string[] {
  const template = `src/config/templates/${wranglerTemplateFilename(mode)}`;
  return lost.map(
    ({ table, key }) =>
      `Warning: the ${mode} wrangler.toml keeps no ${key} (${table} vars): add it to ${template} and switch again.`,
  );
}

/** Names as one flat JSON object, `top-level` first: the shape messages print. */
export function workerNamesToJson(names: WorkerNames): string {
  return JSON.stringify({ 'top-level': names.topLevel ?? null, ...nullForMissing(names.env) });
}

function nullForMissing(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | null> {
  return Object.fromEntries(Object.entries(env).map(([key, name]) => [key, name ?? null]));
}

function indent(message: string): string[] {
  return message.split('\n').map((line) => `    ${line}`);
}

function changeLines(changes: readonly WorkerNameChange[]): string[] {
  return changes.map(
    (change) =>
      `  ${change.target}: "${change.current}" -> ${
        change.next === undefined ? '(none)' : `"${change.next}"`
      }`,
  );
}

function oldNames(changes: readonly WorkerNameChange[]): string {
  return [...new Set(changes.map((change) => change.current))]
    .map((name) => `"${name}"`)
    .join(', ');
}

/** E11: nothing changes. Lists the current file's named targets. */
export function formatWorkerNamesUnchanged(current: WorkerNames): string {
  const named = [['top-level', current.topLevel], ...Object.entries(current.env)].filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  return `[0/7] Worker names unchanged: ${named.map(([target, name]) => `${target}=${name}`).join(', ')}`;
}

/** E12: at least one name would change and the flag is absent. */
export function formatRetargetRefusal(options: {
  changes: readonly WorkerNameChange[];
  mode: Mode;
  packageName: unknown;
}): string {
  const { changes, mode, packageName } = options;
  const source = typeof packageName === 'string' ? JSON.stringify(packageName) : 'not set';
  return [
    'Mode switch refused: wrangler.toml declares Worker names this switch would change.',
    ...changeLines(changes),
    `The new names come from package.json "name" (${source}) through ${TEMPLATE_DIR}/${wranglerTemplateFilename(mode)}.`,
    `To keep these deploy targets: write the current names into BOTH ${TEMPLATE_DIR}/${wranglerTemplateFilename('static')} and ${TEMPLATE_DIR}/${wranglerTemplateFilename('ssr')}, then run the switch again.`,
    `To move them: pnpm mode:${mode} ${RETARGET_FLAG}`,
    `  The next deploy then creates the new Workers and leaves ${oldNames(changes)} deployed and serving their last version until you delete them in Cloudflare.`,
    NOTHING_CHANGED,
  ].join('\n');
}

/** E13: the flag is passed; the switch goes ahead after saying what it moves. */
export function formatRetargetNotice(changes: readonly WorkerNameChange[]): string {
  return [
    `[0/7] Retargeting Workers (${RETARGET_FLAG}):`,
    ...changeLines(changes),
    `  ${oldNames(changes)} stay deployed and serving their last version until you delete them in Cloudflare.`,
  ].join('\n');
}

/** E6: wrangler cannot be loaded. The flag does not bypass an install fault. */
export function formatReaderUnavailable(websiteRoot: string, reason: string): string {
  return [
    `Mode switch refused: cannot load wrangler's config reader from ${websiteRoot} (${reason}). Run pnpm install.`,
    NOTHING_CHANGED,
  ].join('\n');
}

/** E7: the reader answered a known file wrongly, or threw on it. */
export function formatReaderFault(
  options:
    | { expected: WorkerNames; actual: WorkerNames; version: string }
    | { expected: WorkerNames; error: string; version: string },
): string {
  const expected = workerNamesToJson(options.expected);
  const head =
    'actual' in options
      ? [
          `Mode switch refused: wrangler's config reader returned ${workerNamesToJson(options.actual)} for a known file, expected ${expected}.`,
        ]
      : [
          `Mode switch refused: wrangler's config reader threw on a known file, expected ${expected}:`,
          ...indent(options.error),
        ];
  return [
    ...head,
    `The installed wrangler (${options.version}) no longer reads Worker names the way this script expects; update scripts/wrangler-worker-names.ts.`,
    NOTHING_CHANGED,
  ].join('\n');
}

/** E8: wrangler rejects the existing file, so its names cannot be compared. */
export function formatCurrentRejected(message: string): string {
  return [
    'Mode switch refused: wrangler rejects the existing wrangler.toml, so its Worker names cannot be compared:',
    ...indent(message),
    `Fix the file, or pass ${RETARGET_FLAG} to overwrite it.`,
    NOTHING_CHANGED,
  ].join('\n');
}

/** E9: E8 with the flag. */
export function formatCurrentRejectedOverwrite(): string {
  return `[0/7] wrangler rejects the existing wrangler.toml; overwriting it (${RETARGET_FLAG}).`;
}

/** E10: the mode template renders a file wrangler rejects. Never written. */
export function formatNextRejected(mode: Mode, message: string): string {
  return [
    `Mode switch refused: ${TEMPLATE_DIR}/${wranglerTemplateFilename(mode)} renders a wrangler.toml that wrangler rejects:`,
    ...indent(message),
    NOTHING_CHANGED,
  ].join('\n');
}

/**
 * What comparing the two files produced, in the order it is established:
 * the reader is proved on a known file first (`reader-fault`), then the next
 * file is read (`next-rejected`), then the current one (`current-rejected`).
 */
export type ComparisonResult =
  | {
      readonly kind: 'reader-fault';
      readonly expected: WorkerNames;
      readonly actual: WorkerNames;
      readonly version: string;
    }
  | {
      readonly kind: 'reader-fault';
      readonly expected: WorkerNames;
      readonly error: string;
      readonly version: string;
    }
  | { readonly kind: 'next-rejected'; readonly message: string }
  | { readonly kind: 'current-rejected'; readonly message: string }
  | {
      readonly kind: 'compared';
      readonly current: WorkerNames;
      readonly next: WorkerNames;
      /** Each file's own `vars` keys, by table; absent when the reader cannot list them. */
      readonly currentVars?: VarKeys;
      readonly nextVars?: VarKeys;
    };

/**
 * Maps a comparison and the flag to the cell it selects: a refusal (exit 1,
 * nothing written) or a notice after which the switch runs. The flag bypasses
 * only a decision about names (E8, E12), never a reader or template fault.
 */
export function decidePreflight(
  result: ComparisonResult,
  context: { retargetWorkers: boolean; mode: Mode; packageName: unknown },
): { refusal: string } | { notice: string } {
  switch (result.kind) {
    case 'reader-fault':
      return { refusal: formatReaderFault(result) };
    case 'next-rejected':
      return { refusal: formatNextRejected(context.mode, result.message) };
    case 'current-rejected':
      return context.retargetWorkers
        ? { notice: formatCurrentRejectedOverwrite() }
        : { refusal: formatCurrentRejected(result.message) };
    case 'compared': {
      const changes = diffWorkerNames(result.current, result.next);
      if (changes.length === 0) {
        return { notice: formatWorkerNamesUnchanged(result.current) };
      }
      return context.retargetWorkers
        ? { notice: formatRetargetNotice(changes) }
        : {
            refusal: formatRetargetRefusal({
              changes,
              mode: context.mode,
              packageName: context.packageName,
            }),
          };
    }
  }
}
