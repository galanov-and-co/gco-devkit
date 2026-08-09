/**
 * Read the frontend template's pseudo-locale gate REGISTRY from devkit's side.
 *
 * `GATES` in `templates/components/frontend/scripts/i18n/pseudo-status.ts` is the
 * one place that says which pseudo-locale gates exist and which of them are
 * DECLARATION-GATED (they no-op when the manifest declares no pseudo-locale)
 * versus LOCALE-INDEPENDENT (they grade every project). Devkit cannot import that
 * module — the frontend template's `tsconfig.json` extends `astro/tsconfigs/strict`,
 * which only a generated project installs — so it is read as TEXT, exactly as the
 * neighbouring devkit tests read `.eta` templates.
 *
 * **Why this exists at all.** That partition has been restated by hand in at least
 * four places — a workflow comment, a test's exclusion constant, the corpus, and
 * the registry's own prose — and a hand-written restatement has gone stale in
 * every review cycle of this plan, each time corrected as an instance. Anything
 * devkit-side that needs the partition derives it here instead — with one
 * deliberate exception: `pseudo-status.unit.test.ts`'s `EXPECTED_CLASSIFICATION`
 * is a hand-written second opinion, and its whole value is that it does NOT
 * derive from `GATES`, so a mis-classification makes the two disagree.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PACKAGE_ROOT } from './devkit-root.js';

/** The registry's home, template-relative and repo-relative. */
export const FRONTEND_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/frontend');
const REGISTRY_FILE = 'scripts/i18n/pseudo-status.ts';

/** One registry entry, as much of it as a text read can recover. */
export interface PseudoGate {
  readonly id: string;
  /** `script` gates name a `package.json` script; `file` gates name a path. */
  readonly kind: 'script' | 'file';
  /** The script name, or the template-relative file path. */
  readonly name: string;
  /** True when the gate no-ops on a project declaring no pseudo-locale. */
  readonly declarationGated: boolean;
}

/**
 * Every entry in `GATES`, parsed out of the registry's source.
 *
 * Throws rather than returning an empty list: a parser that silently recovered
 * nothing would make every derivation built on it vacuous, and vacuous is the
 * failure mode this module exists to remove.
 */
export async function readPseudoGates(): Promise<PseudoGate[]> {
  const source = await readFile(path.join(FRONTEND_TEMPLATE, REGISTRY_FILE), 'utf-8');
  const start = source.indexOf('export const GATES');
  if (start < 0) {
    throw new Error(
      `${REGISTRY_FILE} has no \`export const GATES\` — the pseudo-locale gate registry moved or ` +
        'was renamed, and every devkit-side derivation of the declaration-gated partition is now ' +
        'reading nothing',
    );
  }
  const body = source.slice(start, source.indexOf('\n];', start));

  const gates: PseudoGate[] = [];
  const entry =
    /id:\s*'([^']+)'[\s\S]*?requires:\s*\{\s*kind:\s*'(script|file)',\s*name:\s*'([^']+)'\s*\}[\s\S]*?needsPseudoLocale:\s*(true|false)/g;
  for (const match of body.matchAll(entry)) {
    gates.push({
      id: match[1]!,
      kind: match[2] as 'script' | 'file',
      name: match[3]!,
      declarationGated: match[4] === 'true',
    });
  }

  if (gates.length === 0) {
    throw new Error(
      `parsed no entries out of \`GATES\` in ${REGISTRY_FILE} — its literal shape changed and this ` +
        'reader can no longer see it, so anything derived from it would be silently empty',
    );
  }

  // THE DENOMINATOR. `entry` bridges its fields with `[\s\S]*?`, and `GateSpec`
  // is an interface, so property order inside an entry is free: moving a field
  // above another typechecks, changes nothing at runtime, and lets one match run
  // past the end of its own entry and swallow the next — two entries in, one out.
  // A PARTIAL list is the dangerous outcome, not an empty one: every consumer
  // asserts only that the derivation is non-empty, so a short list reads as a
  // working parse while whatever it dropped is silently unguarded. Counting the
  // `id:` keys independently of the entry pattern is what makes that visible.
  const declared = [...body.matchAll(/\bid:\s*'/g)].length;
  if (declared !== gates.length) {
    throw new Error(
      `\`GATES\` in ${REGISTRY_FILE} declares ${declared} \`id:\` key(s) but this reader recovered ` +
        `${gates.length} — the entry SHAPE drifted (a reordered or reshaped property lets one ` +
        'match span into the following entry and merge the two), so the derivation is partial ' +
        'and whatever it dropped is excluded from nothing',
    );
  }
  return gates;
}

/** The gates that grade a project whatever it declares. */
export function localeIndependent(gates: readonly PseudoGate[]): PseudoGate[] {
  return gates.filter((gate) => !gate.declarationGated);
}

/** The gates that no-op when no pseudo-locale is declared. */
export function declarationGated(gates: readonly PseudoGate[]): PseudoGate[] {
  return gates.filter((gate) => gate.declarationGated);
}
