import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { flagEnabled } from '../args.js';
import type { Logger, VerbContext } from '../context.js';
import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, type ExitCode } from '../gh.js';
import { ITEM_VERBS } from '../usage.js';

/**
 * The canonical `issues:*` block: one script per item verb, in verb-list order.
 *
 * Generated from `ITEM_VERBS`, never hand-written, so a verb added to the package reaches
 * every consumer the next time this runs — and `--check` fails where it has not.
 */
export function scriptBlock(): Record<string, string> {
  return Object.fromEntries(ITEM_VERBS.map((verb) => [`issues:${verb}`, `pnpm exec issues ${verb}`]));
}

export type ScriptChange =
  | { kind: 'added'; name: string; value: string }
  | { kind: 'rewrote'; name: string; value: string; was: string };

export interface PlannedInstall {
  changes: ScriptChange[];
  /** The file's new text; identical to the input when `changes` is empty. */
  text: string;
}

/**
 * The indentation `package.json` is written with: the leading whitespace of its first
 * indented line, or two spaces for a file with none.
 */
function detectIndent(text: string): string {
  return /^([ \t]+)\S/m.exec(text)?.[1] ?? '  ';
}

/**
 * Plan the block's installation into one `package.json` text. Pure: nothing is read or
 * written here.
 *
 * - Every script outside the canonical block is left exactly where it is, with its value.
 * - A canonical script already present with the canonical value is left untouched.
 * - A canonical script present with a different value is rewritten IN PLACE, keeping its
 *   position, and named in the report.
 * - A missing canonical script is appended to `scripts`, in verb-list order.
 * - No `scripts` key: one is appended to the manifest.
 *
 * Key order is JSON insertion order, so a value rewritten in place keeps its position. The
 * file's indentation and its trailing newline (present or absent) are preserved. When
 * nothing changes, `text` is the input byte for byte.
 */
export function planInstall(text: string): PlannedInstall {
  const manifest = JSON.parse(text) as unknown;
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error('package.json is not a JSON object');
  }
  const record = manifest as Record<string, unknown>;
  const existing = record['scripts'];
  if (existing !== undefined && (typeof existing !== 'object' || existing === null || Array.isArray(existing))) {
    throw new Error('package.json `scripts` is not an object');
  }
  const scripts: Record<string, unknown> = { ...((existing as Record<string, unknown> | undefined) ?? {}) };

  const changes: ScriptChange[] = [];
  for (const [name, value] of Object.entries(scriptBlock())) {
    if (!Object.hasOwn(scripts, name)) {
      scripts[name] = value;
      changes.push({ kind: 'added', name, value });
    } else if (scripts[name] !== value) {
      changes.push({ kind: 'rewrote', name, value, was: String(scripts[name]) });
      scripts[name] = value;
    }
  }

  if (changes.length === 0) return { changes, text };

  record['scripts'] = scripts;
  const trailingNewline = text.endsWith('\n') ? '\n' : '';
  return { changes, text: `${JSON.stringify(record, null, detectIndent(text))}${trailingNewline}` };
}

function report({ log, changes, check }: { log: Logger; changes: readonly ScriptChange[]; check: boolean }): void {
  for (const change of changes) {
    const verb = check ? (change.kind === 'added' ? 'would add' : 'would rewrite') : change.kind;
    log(
      change.kind === 'added'
        ? `  ${verb} ${change.name}: ${change.value}`
        : `  ${verb} ${change.name}: ${change.value} (was: ${change.was})`,
    );
  }
}

/**
 * Write the `issues:*` block into the invoking repository's `package.json`.
 *
 * Idempotent under repetition. `--check` writes nothing and exits 1 when a change would be
 * made — usable by `gco-doctor` and CI. An unreadable or malformed manifest exits 2: nothing
 * was attempted.
 */
export function installScripts(context: VerbContext): Promise<ExitCode> {
  // Every step is synchronous; the executor turns a throw into a rejection, as an `async` body would.
  return new Promise((resolve) => {
    resolve(installScriptsNow(context));
  });
}

function installScriptsNow(context: VerbContext): ExitCode {
  const { log } = context;
  const check = context.flags['check'] !== undefined && flagEnabled(context.flags['check']);
  const file = path.join(context.cwd, 'package.json');

  let planned: PlannedInstall;
  try {
    planned = planInstall(readFileSync(file, 'utf8'));
  } catch (error) {
    log(`issues install-scripts: could not read ${file} — ${error instanceof Error ? error.message : String(error)}.`);
    log('  Run it from the root of the repository whose package.json should carry the block.');
    return EXIT_CANNOT_RUN;
  }

  if (planned.changes.length === 0) {
    log(`issues install-scripts: ${file} is up to date (${ITEM_VERBS.length} issues:* scripts).`);
    return EXIT_OK;
  }

  if (check) {
    log(`issues install-scripts --check: ${file} is out of date. Nothing was written.`);
    report({ log, changes: planned.changes, check });
    log('  Run `pnpm exec issues install-scripts` to write the block.');
    return EXIT_REFUSED;
  }

  try {
    writeFileSync(file, planned.text);
  } catch (error) {
    log(`issues install-scripts: could not write ${file} — ${error instanceof Error ? error.message : String(error)}.`);
    return EXIT_CANNOT_RUN;
  }
  log(`issues install-scripts: updated ${file}.`);
  report({ log, changes: planned.changes, check });
  return EXIT_OK;
}
