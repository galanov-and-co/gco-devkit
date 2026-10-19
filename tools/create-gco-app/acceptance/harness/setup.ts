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
 * And it keeps every repository above `$TMPDIR` undiscoverable in the worker
 * (`outside-any-repository.ts`, gco-devkit#1037).
 */

import { afterAll } from 'vitest';
import { reapChildProcessGroups } from './exec.js';
import { confineGitBelowTmpdir } from './outside-any-repository.js';
import { cleanupAll } from './workspace.js';

// The acceptance config applied it in the main process; again here, so a worker started some other way holds it too.
confineGitBelowTmpdir();

afterAll(async () => {
  // Reap BEFORE cleanup: a surviving child still writing into a scaffold dir
  // races `fs.rm` into an ENOTEMPTY, which reads as a flaky teardown rather
  // than the leaked process it is.
  reapChildProcessGroups();
  await cleanupAll();
});
