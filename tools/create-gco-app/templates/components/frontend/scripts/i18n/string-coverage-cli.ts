#!/usr/bin/env tsx
/**
 * CLI entry for the pseudo-locale string-coverage sweep.
 *
 *   pnpm i18n:string-coverage    fail when a pseudo page renders text that
 *                                never reached the message catalog
 *
 * Thin, following `scripts/i18n/leak-sweep-cli.ts` exactly: everything with a
 * decision in it lives in `string-coverage.ts` (the property),
 * `string-coverage-scan.ts` (the extraction) and `string-coverage-allowlist.ts`
 * (the exceptions). What is left here is the part CI depends on — the exit code,
 * the green-but-did-nothing cases, and the message that tells them apart.
 *
 * THREE WAYS THIS EXITS 0, AND ONLY ONE OF THEM GRADED ANYTHING:
 *
 *  1. **No pseudo-locale declared** — the script-level no-op, the second of the
 *     two layers 2.7 established. The first layer is in the reusable workflow,
 *     which skips its whole step when the project has no `i18n:string-coverage`
 *     script at all; that is the shape of every repository scaffolded before
 *     this sweep existed.
 *  2. **SSR mode** — a named skip. See below: this is a decision RE-TAKEN for
 *     this sweep, not one inherited.
 *  3. **A clean sweep** — and only this one carries counts.
 *
 * EXIT 1 is a finding. EXIT 2 is the sweep being unable to answer — a malformed
 * allowlist, an unusable selector, an unreadable manifest.
 *
 * ## THE SSR SKIP IS THIS SWEEP'S OWN DECISION
 *
 * The scaffold's pages carry no `prerender` export (VC #14), so under
 * `output: 'server'` `astro build` emits no HTML and there is nothing on disk to
 * read. The leak sweep takes a named skip there and this sweep takes the same
 * one — but NOT by inheritance, and the difference matters to anyone weighing
 * the gap.
 *
 * The leak sweep's SSR gap is bounded by shared source: `frontend-locale.test.ts`
 * gates `BaseLayout.astro.eta`, `alternate-links.ts` and the sitemap block
 * against any mode token, and `pseudo-negotiation.unit.test.ts` covers the one
 * mode-specific surface. **No such argument bounds THIS sweep.** It is the only
 * instrument that reports text which never reached the catalog, and a
 * mode-conditional page could render an uncatalogued string with no shared
 * source to gate.
 *
 * **What the gap costs, stated narrowly and honestly:** an SSR project declares
 * the locale, pays the client-bundle cost in every build (VC #16), and gets no
 * RENDERED-OUTPUT proof that its user-facing text is catalog-sourced. What it
 * keeps is `local/no-hardcoded-user-string` (VC #18), which enforces the same
 * property at SOURCE level in every mode over the same five attributes. So the
 * gap is exactly "what that rule's attribute set and its `eslint-disable`
 * exceptions let through" — real, bounded, nameable, and not total.
 *
 * The alternative — a running-app harness — is recorded as a residual for plan
 * step 7.5 rather than built here, with its enabling condition stated as a
 * dependency: under `output: 'server'` there is no served static HTML at all.
 * Astro 7 daemonizing `astro preview` under a detected agent is not one:
 * `astro preview --ignore-lock` stays in the foreground under Playwright's
 * `webServer`.
 *
 * `process.exitCode` rather than `process.exit()`: on a pipe a write is
 * asynchronous, and `process.exit()` can cut the report this script exists to
 * print.
 */

import path from 'node:path';
import process from 'node:process';

import { MANIFEST_FILENAME, planFor, readDeclaration } from './pseudo-catalog.ts';
import { STRING_COVERAGE_ALLOWLIST } from './string-coverage-allowlist.ts';
import { scanPseudoDocuments } from './string-coverage-scan.ts';
import { coverage, formatReport, validateAllowlist } from './string-coverage.ts';
import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';
import { isPseudoLocale } from '../../src/i18n/locale-choices.ts';
import { detectFrontendMode } from '../frontend-mode.ts';

const LABEL = 'i18n:string-coverage';

/** Where the sweep looks, relative to the component. */
const DIST_DIR = 'dist';

try {
  const componentDir = process.cwd();
  const declaration = await readDeclaration(componentDir);
  const plan = planFor(declaration);

  if (plan.kind === 'no-op') {
    process.stdout.write(
      `${LABEL}: no-op: ${MANIFEST_FILENAME} declares no pseudo-locale ` +
        `(i18n.locales = [${declaration.locales.join(', ')}]) — there is no pseudo page whose ` +
        'text carries the provenance tag this sweep grades against\n',
    );
  } else {
    const mode = await detectFrontendMode(componentDir);
    if (mode === 'ssr') {
      process.stdout.write(
        `${LABEL}: SKIPPED: this frontend is in SSR mode (\`output: 'server'\`), where the ` +
          "scaffold's pages carry no `prerender` export and `astro build` emits no HTML to " +
          'grade. UNCOVERED HERE: rendered-output proof that user-facing text is ' +
          'catalog-sourced. STILL COVERED: `local/no-hardcoded-user-string`, which enforces the ' +
          'same property at source level in every mode over the same five attributes\n',
      );
    } else {
      // Throws on a wildcard or an empty reason — exit 2, not exit 1: a
      // malformed allowlist makes the verdict untrustworthy in BOTH directions,
      // which is "cannot answer" rather than "found a defect".
      validateAllowlist(STRING_COVERAGE_ALLOWLIST);

      // COMPONENT_ROOT is the scaffolder-rendered Astro `base` — `/` for a sole
      // frontend, `/<name>/` when there are two or more. `base` and `outDir`
      // move in lockstep, so on a multi-frontend project the pseudo document is
      // `dist/<name>/en-XA/index.html` and the locale is the segment AFTER the
      // base. Reading segment 0 instead finds zero pseudo documents and the
      // self-proof fails permanently — a real defect the leak sweep shipped once.
      const scan = await scanPseudoDocuments({
        distDir: path.join(componentDir, DIST_DIR),
        pseudoTag: plan.pseudoLocale,
        basePath: COMPONENT_ROOT,
        allowlist: STRING_COVERAGE_ALLOWLIST,
      });

      const report = coverage({
        pseudoTag: plan.pseudoLocale,
        documents: scan.documents,
        pseudoDocuments: scan.pseudoDocuments,
        loci: scan.loci,
        unclassifiedMetas: scan.unclassifiedMetas,
        metasSeen: scan.metasSeen,
        metasCopyBearing: scan.metasCopyBearing,
        metasNonCopy: scan.metasNonCopy,
        allowlist: STRING_COVERAGE_ALLOWLIST,
        // From the DECLARATION, not from the page: an allowlist entry whose
        // surface is conditional on the project's shape must be judged against
        // the same INPUT the surface's own mount guard reads, or "the element is
        // absent" and "the entry is dead" become the same statement. The
        // threshold applied to that input is a second implementation of the
        // guard's, held to it by a gate in the scaffolder's repository.
        userFacingLocales: declaration.locales.filter((tag) => !isPseudoLocale(tag)).length,
      });

      const stream = report.status === 'clean' ? process.stdout : process.stderr;
      stream.write(`${LABEL}: ${formatReport(report)}\n`);
      if (report.status !== 'clean') process.exitCode = 1;
    }
  }
} catch (error) {
  process.stderr.write(`${LABEL}: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
