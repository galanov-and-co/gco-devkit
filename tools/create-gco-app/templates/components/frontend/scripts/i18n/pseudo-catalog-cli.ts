/**
 * CLI entry for the pseudo-locale catalog.
 *
 *   pnpm i18n:pseudo         regenerate messages/<pseudo>.json
 *   pnpm i18n:pseudo:check   fail when it drifts from what regeneration produces
 *
 * Thin, following `scripts/seo/seo-validation-cli.ts`: everything with a decision
 * in it lives in `pseudo-catalog.ts`. What is left here is small and is
 * nonetheless the whole contract CI depends on — the `--check` flag, the
 * component directory, the stdout/stderr split, and the EXIT CODE. Remove the
 * failing exit code below and `i18n:pseudo:check` reports success on a
 * hand-edited catalog forever, with every other gate still green, so
 * `pseudo-catalog.unit.test.ts` spawns this file rather than calling the module.
 *
 * `process.exitCode` rather than `process.exit()`: on a pipe, a write is
 * asynchronous, and `process.exit()` can cut the message this script exists to
 * print. Setting the code lets the process end on its own with the output
 * flushed.
 */

import process from 'node:process';

import { isFailure, runPseudoCatalog } from './pseudo-catalog.ts';

const check = process.argv.includes('--check');
const label = check ? 'i18n:pseudo:check' : 'i18n:pseudo';

try {
  const outcome = await runPseudoCatalog({ componentDir: process.cwd(), check });

  // The message carries its own verdict word ("no-op: …", "wrote …", "… is not
  // what …"), so a reader of a CI log sees WHY a green step did nothing without
  // opening the script.
  const stream = isFailure(outcome) ? process.stderr : process.stdout;
  stream.write(`${label}: ${outcome.message}\n`);

  if (isFailure(outcome)) process.exitCode = 1;
} catch (error) {
  // Exit 2, distinct from the exit 1 a real drift produces: this is the script
  // being unable to answer, not an answer of "drifted". `pseudo-catalog.ts`
  // words these deliberately — a missing project manifest, a catalog that is not
  // JSON — and a raw stack trace would bury the wording it chose.
  process.stderr.write(`${label}: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
