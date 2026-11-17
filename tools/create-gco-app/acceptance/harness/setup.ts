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
 * tests and the scaffold copies it and each of its tests made, with their copy
 * time, and writes the file's ledger part
 * when the file ends. `global-setup.ts` merges the parts at teardown.
 *
 * And it empties and stops the run's builder when the file ends, even when an earlier step
 * failed (`file-end.ts`).
 */

import { afterAll, beforeAll, beforeEach } from 'vitest';
import { reapChildProcessGroups } from './exec.js';
import { endFile } from './file-end.js';
import { type CopyTally, flushLedgerPart, recordTestCopies, recordTestPassed } from './ledger.js';
import { cleanupAll, copyStats } from './workspace.js';

/** The copies made, and their time, since `from`. */
function copiesSince(from: CopyTally): CopyTally {
  const { copies, copyMs } = copyStats();
  return { copies: copies - from.copies, copyMs: copyMs - from.copyMs };
}

let atStart: CopyTally = { copies: 0, copyMs: 0 };

beforeAll(() => {
  atStart = copiesSince({ copies: 0, copyMs: 0 });
});

beforeEach(({ onTestFinished }) => {
  const atTestStart = copiesSince({ copies: 0, copyMs: 0 });
  onTestFinished(({ task }) => {
    if (task.result?.state === 'pass') recordTestPassed();
    recordTestCopies(task.fullTestName ?? task.name, copiesSince(atTestStart));
  });
});

// vitest parses a hook's first parameter as a fixture pattern, so it must be a
// destructuring one; the suite is the second.
afterAll(async ({}, suite) => {
  await endFile({
    flush: () => flushLedgerPart(suite.file.filepath, copiesSince(atStart)),
    reap: reapChildProcessGroups,
    cleanup: cleanupAll,
  });
});
