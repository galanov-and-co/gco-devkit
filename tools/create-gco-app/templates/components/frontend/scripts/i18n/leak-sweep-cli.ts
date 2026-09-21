#!/usr/bin/env tsx
/**
 * CLI entry for the pseudo-locale leak sweep.
 *
 *   pnpm i18n:leak-sweep    fail when a built document names the pseudo-locale
 *                           where it must not
 *
 * Thin, following `scripts/i18n/pseudo-catalog-cli.ts`: everything with a
 * decision in it lives in `leak-sweep.ts` (the property) and `leak-sweep-scan.ts`
 * (the extraction). What is left here is the part CI depends on — the exit code,
 * the two green-but-did-nothing cases, and the message that tells them apart.
 *
 * THREE WAYS THIS EXITS 0, AND ONLY ONE OF THEM SWEPT ANYTHING:
 *
 *  1. **No pseudo-locale declared** — the script-level no-op, the second of the
 *     two layers 2.7 established for the drift check. The first layer is in the
 *     reusable workflow, which skips its whole step when the project has no
 *     `i18n:leak-sweep` script at all; that is the shape of every repository
 *     scaffolded before this sweep existed, and it receives the workflow the
 *     moment the shared major tag moves.
 *  2. **SSR mode** — a named skip, decided once for both artifact sweeps. The
 *     scaffold's pages carry no `prerender` export, so under `output: 'server'`
 *     `astro build` emits no HTML at all and there is nothing on disk to sweep.
 *     Reporting "clean" there would be a gate describing an empty directory.
 *  3. **A clean sweep** — and only this one carries counts.
 *
 * Every one of them prints WHY, because a skip and a pass share an exit code and
 * only the message tells them apart.
 *
 * `process.exitCode` rather than `process.exit()`: on a pipe a write is
 * asynchronous, and `process.exit()` can cut the report this script exists to
 * print.
 */

import path from 'node:path';
import process from 'node:process';

import { catalogEvidence, scanDist } from './leak-sweep-scan.ts';
import { formatReport, sweep } from './leak-sweep.ts';
import { MANIFEST_FILENAME, planFor, readDeclaration } from './pseudo-catalog.ts';
import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';
import { detectFrontendMode } from '../frontend-mode.ts';

const LABEL = 'i18n:leak-sweep';

/** Where the sweep looks, relative to the component. */
const DIST_DIR = 'dist';
const MESSAGES_DIR = 'messages';

try {
  const componentDir = process.cwd();
  const declaration = await readDeclaration(componentDir);
  const plan = planFor(declaration);

  if (plan.kind === 'no-op') {
    // `planFor` decides; the wording is this check's own, because its reason
    // ("nothing to generate or compare") is the drift check's and would be
    // describing the wrong gate here.
    process.stdout.write(
      `${LABEL}: no-op: ${MANIFEST_FILENAME} declares no pseudo-locale ` +
        `(i18n.locales = [${declaration.locales.join(', ')}]) — there is no tag that ` +
        'could leak, so there is nothing to sweep for\n',
    );
  } else {
    const mode = await detectFrontendMode(componentDir);
    if (mode === 'ssr') {
      // The SSR position, applied. See the module docblock — and note this is
      // NOT the same as "the exclusions do not hold in SSR": the negotiators are
      // the only mode-specific surface and they leave no artifact in either
      // mode, which is why they are covered by an assertion in the project's own
      // unit suite (`src/i18n/pseudo-negotiation.unit.test.ts`) rather than here.
      process.stdout.write(
        `${LABEL}: SKIPPED: this frontend is in SSR mode (\`output: 'server'\`), where the ` +
          "scaffold's pages carry no `prerender` export and `astro build` emits no HTML to " +
          'sweep. The negotiator exclusions are covered by ' +
          'src/i18n/pseudo-negotiation.unit.test.ts, which needs no artifact\n',
      );
    } else {
      // COMPONENT_ROOT is the scaffolder-rendered Astro `base` — `/` for a sole
      // frontend, `/<name>/` when there are two or more. The sweep needs it
      // because `base` and `outDir` move in lockstep: on a multi-frontend
      // project the emitted path is `dist/<name>/en-XA/index.html`, so the
      // locale is the segment AFTER the base. Reading segment 0 instead
      // classifies every pseudo document as non-pseudo, and the sweep then fails
      // permanently while reporting the pseudo page's own `lang` as a leak.
      const documents = await scanDist(
        path.join(componentDir, DIST_DIR),
        plan.pseudoLocale,
        COMPONENT_ROOT,
      );
      const evidence = await catalogEvidence({
        messagesDir: path.join(componentDir, MESSAGES_DIR),
        defaultLocale: plan.defaultLocale,
        pseudoLocale: plan.pseudoLocale,
        documents,
      });
      const report = sweep({
        pseudoTag: plan.pseudoLocale,
        documents: documents.map((entry) => entry.document),
        evidence,
      });

      const stream = report.status === 'clean' ? process.stdout : process.stderr;
      stream.write(`${LABEL}: ${formatReport(report)}\n`);
      if (report.status !== 'clean') process.exitCode = 1;
    }
  }
} catch (error) {
  // Exit 2, distinct from the exit 1 a real leak produces: this is the sweep
  // being unable to answer, not an answer of "leaked".
  process.stderr.write(`${LABEL}: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
