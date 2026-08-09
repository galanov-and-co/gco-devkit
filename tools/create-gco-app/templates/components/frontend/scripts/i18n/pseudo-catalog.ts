/**
 * `pnpm i18n:pseudo` / `pnpm i18n:pseudo:check` — regenerate the pseudo-locale
 * catalog, or fail on drift.
 *
 * The catalog is COMMITTED rather than generated at build time, and that is why
 * this script exists. `Dockerfile`'s base stage copies `messages/` BEFORE
 * `pnpm install`, and `prepare` is what compiles Paraglide — so a catalog
 * produced during the build would be absent exactly when the compiler needs it,
 * and `src/i18n/catalog-parity.unit.test.ts` would fail on a fresh checkout.
 * A committed, mechanically generated file needs a mechanical owner for
 * `portfolio/rules/i18n.md` §3's "never hand-edit it": this is it.
 *
 * TWO NO-OP LAYERS, and they answer different questions. This file is the
 * SECOND: it no-ops, by NAME, when the project's manifest declares no
 * pseudo-locale — the common case, and the case where failing would punish a
 * project for a locale it never asked for. The first layer is in the reusable
 * CI workflow, which skips its whole step when a project has no
 * `i18n:pseudo:check` script at all, because a project scaffolded before this
 * script existed still receives the workflow through the shared major tag.
 *
 * A named no-op, not a silent one: "nothing to do" and "the check did not run"
 * are the same exit code, and only the message tells them apart.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Sibling before parent, matching `scripts/seo/seo-validation.ts`: `import/order`
// ranks a `../../src/**` specifier last here, and a violation of it does not
// report — it CRASHES `eslint .` at exit 2 with a TypeError and no findings at
// all, for the whole project (eslint-plugin-import 2.32 on ESLint 10).
import { pseudoLocalizeCatalogJson } from './pseudo-transform.ts';
import { isPseudoLocale } from '../../src/i18n/locale-choices.ts';

/** The project manifest, and the only declaration of what locales exist. */
export const MANIFEST_FILENAME = '.gco.spec.json';

/** The remedy printed on every failure, so the fix never needs looking up. */
export const REGENERATE_COMMAND = 'pnpm i18n:pseudo';

/** The declared locale block, as `.gco.spec.json` carries it. */
export interface Declaration {
  readonly defaultLocale: string;
  readonly locales: readonly string[];
}

/** What this run should do, decided before any file is read or written. */
export type PseudoCatalogPlan =
  | { readonly kind: 'generate'; readonly pseudoLocale: string; readonly defaultLocale: string }
  | { readonly kind: 'no-op'; readonly reason: string };

/** The outcome, as a status a caller can branch on plus a message for a human. */
export interface PseudoCatalogOutcome {
  readonly status: 'no-op' | 'written' | 'unchanged' | 'drifted' | 'missing';
  readonly message: string;
}

/** True when the outcome should fail the process. */
export function isFailure(outcome: PseudoCatalogOutcome): boolean {
  return outcome.status === 'drifted' || outcome.status === 'missing';
}

/**
 * Decide what to do from the declaration alone.
 *
 * Separated from every filesystem effect so the no-op branch — the one that must
 * never be reachable by accident and never fail a project — is testable without
 * a project.
 */
export function planFor(declaration: Declaration): PseudoCatalogPlan {
  const pseudo = declaration.locales.filter((tag) => isPseudoLocale(tag));
  if (pseudo.length === 0) {
    return {
      kind: 'no-op',
      reason:
        `${MANIFEST_FILENAME} declares no pseudo-locale ` +
        `(i18n.locales = [${declaration.locales.join(', ')}]) — nothing to generate or compare`,
    };
  }
  return { kind: 'generate', pseudoLocale: pseudo[0]!, defaultLocale: declaration.defaultLocale };
}

/**
 * Find and read the project manifest by walking up from the component.
 *
 * A frontend component sits at `<project>/frontend/<name>/`, but the depth is
 * not this script's to assume — a walk keeps it correct if the layout changes,
 * and throwing with the searched root beats defaulting to a manifest-shaped
 * `{}`, which would look exactly like "no pseudo-locale declared" and no-op
 * forever.
 */
export async function readDeclaration(componentDir: string): Promise<Declaration> {
  let dir = path.resolve(componentDir);
  for (;;) {
    const candidate = path.join(dir, MANIFEST_FILENAME);
    let raw: string | undefined;
    try {
      raw = await readFile(candidate, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (raw !== undefined) {
      const spec = JSON.parse(raw) as { i18n?: Declaration };
      if (!spec.i18n) throw new Error(`${candidate} carries no i18n block`);
      return spec.i18n;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `No ${MANIFEST_FILENAME} found above ${componentDir} — the pseudo-locale catalog is ` +
          'generated from the project manifest, so it cannot run outside a scaffolded project',
      );
    }
    dir = parent;
  }
}

/**
 * Regenerate the pseudo catalog, or compare it against what regeneration would
 * produce.
 *
 * The comparison is on BYTES, not on parsed values: `catalog-parity` already
 * compares key sets, and a hand-edit that preserved the key set is exactly the
 * edit §3 forbids and nothing else would see.
 */
export async function runPseudoCatalog(options: {
  readonly componentDir: string;
  readonly check: boolean;
}): Promise<PseudoCatalogOutcome> {
  const plan = planFor(await readDeclaration(options.componentDir));
  if (plan.kind === 'no-op') {
    return { status: 'no-op', message: `no-op: ${plan.reason}` };
  }

  const messagesDir = path.join(options.componentDir, 'messages');
  const sourcePath = path.join(messagesDir, `${plan.defaultLocale}.json`);
  const targetPath = path.join(messagesDir, `${plan.pseudoLocale}.json`);
  const expected = pseudoLocalizeCatalogJson(await readFile(sourcePath, 'utf-8'));

  if (!options.check) {
    await writeFile(targetPath, expected, 'utf-8');
    return {
      status: 'written',
      message: `wrote messages/${plan.pseudoLocale}.json from messages/${plan.defaultLocale}.json`,
    };
  }

  let actual: string;
  try {
    actual = await readFile(targetPath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {
      status: 'missing',
      message:
        `messages/${plan.pseudoLocale}.json is missing, but ${MANIFEST_FILENAME} declares ` +
        `"${plan.pseudoLocale}". Run \`${REGENERATE_COMMAND}\``,
    };
  }

  if (actual !== expected) {
    return {
      status: 'drifted',
      message:
        `messages/${plan.pseudoLocale}.json is not what messages/${plan.defaultLocale}.json ` +
        'generates. It is produced mechanically and is never hand-edited ' +
        `(portfolio/rules/i18n.md §3). Run \`${REGENERATE_COMMAND}\` and commit the result`,
    };
  }

  return {
    status: 'unchanged',
    message: `messages/${plan.pseudoLocale}.json matches messages/${plan.defaultLocale}.json`,
  };
}
