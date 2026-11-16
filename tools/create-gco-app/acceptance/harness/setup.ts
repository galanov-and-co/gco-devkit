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
 * And it empties and stops the run's builder when the file ends, even when an earlier step
 * failed (`file-end.ts`).
 */

import { afterAll, beforeAll, beforeEach } from 'vitest';
import { reapChildProcessGroups } from './exec.js';
import { endFile } from './file-end.js';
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
  await endFile({
    flush: () => flushLedgerPart(suite.file.filepath, copyStats().copies - copiesAtStart),
    reap: reapChildProcessGroups,
    cleanup: cleanupAll,
  });
});
