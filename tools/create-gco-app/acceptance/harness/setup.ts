/**
 * Global vitest setup for the acceptance suite.
 *
 * Wired via `setupFiles` in `vitest.acceptance.config.ts`. Its first job is to
 * guarantee suite-wide temp-dir cleanup runs once after the whole run — on
 * success and on failure alike (§6.8). Per-scenario/per-mutation cleanup is
 * handled by `workspace.ts` helpers; this is the safety net for anything that
 * escaped (e.g. a generation crash before a scenario registered its own
 * `afterAll`).
 *
 * It also reaps any child process group still live at the end of the file's
 * run. `exec.ts` spawns `detached`, so a child that outlived its `runCommand`
 * promise no longer dies with the worker.
 *
 * It also keeps the run ledger (`ledger.ts`): it counts the file's passed
 * tests and the scaffold copies it made, and writes the file's ledger part
 * when the file ends. `global-setup.ts` merges the parts at teardown.
 *
 * And it empties and stops the run's builder when the file ends (`build-cache.ts`).
 */

import { afterAll, beforeAll, beforeEach } from 'vitest';
import { BUILDX_BUILDER_ENV, pruneAcceptanceBuilder } from './build-cache.js';
import { reapChildProcessGroups } from './exec.js';
import { flushLedgerPart, recordTestPassed } from './ledger.js';
import { cleanupAll, copyStats } from './workspace.js';

let copiesAtStart = 0;

beforeAll(() => {
  copiesAtStart = copyStats().copies;
});

beforeEach(({ onTestFinished }) => {
  onTestFinished(({ task }) => {
    if (task.result?.state === 'pass') recordTestPassed();
  });
});

// vitest parses a hook's first parameter as a fixture pattern, so it must be a
// destructuring one; the suite is the second.
afterAll(async ({}, suite) => {
  flushLedgerPart(suite.file.filepath, copyStats().copies - copiesAtStart);
  // Reap BEFORE cleanup: a surviving child still writing into a scaffold dir
  // races `fs.rm` into an ENOTEMPTY, which reads as a flaky teardown rather
  // than the leaked process it is.
  reapChildProcessGroups();
  await cleanupAll();
  // The next file starts with an empty, stopped builder: a run's cache holds one file's layers.
  await pruneAcceptanceBuilder(process.env[BUILDX_BUILDER_ENV]);
});
