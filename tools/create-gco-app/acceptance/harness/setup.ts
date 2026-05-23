/**
 * Global vitest setup for the acceptance suite.
 *
 * Wired via `setupFiles` in `vitest.acceptance.config.ts`. Its sole job is to
 * guarantee suite-wide temp-dir cleanup runs once after the whole run — on
 * success and on failure alike (§6.8). Per-scenario/per-mutation cleanup is
 * handled by `workspace.ts` helpers; this is the safety net for anything that
 * escaped (e.g. a generation crash before a scenario registered its own
 * `afterAll`).
 */

import { afterAll } from 'vitest';
import { cleanupAll } from './workspace.js';

afterAll(async () => {
  await cleanupAll();
});
