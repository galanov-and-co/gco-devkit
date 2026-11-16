/**
 * The ONE definition of the shared-scaffold fixture path.
 *
 * WHY THIS IS ITS OWN MODULE — the same argument as `devkit-root.ts`, plus one
 * more. `global-setup.ts` (vitest's globalSetup, its own process) and
 * `harness/shared-scaffolds.ts` (imported by every build/run worker fork) both need
 * this path, and neither may import the other: globalSetup pulls in the
 * scaffolder and `harness/exec.ts`, whose module body installs SIGINT/SIGTERM
 * and `process.on('exit')` handlers AT IMPORT TIME. So the constant used to be
 * DECLARED TWICE, with a comment on each copy telling the reader to keep them in
 * lockstep by hand. A leaf module with only node imports is importable from both
 * sides and ends the duplication.
 *
 * WHY THE PATH CARRIES A WORKSPACE DIGEST (collision C-5). `setup()` is
 * DESTRUCTIVE ON ENTRY: right after starting the run ledger it `rm`s the fixture, on
 * both branches including the `GCO_SKIP_SHARED_SCAFFOLDS=1` early return. Under the
 * old fixed name — `$TMPDIR/cga-acceptance-shared-scaffolds.json` — every
 * checkout on the host aimed that `rm` at the SAME file, so a two-second structure
 * iteration loop in one worktree destroyed a 46-minute run-tier run's fixture in
 * another. The victim's forks held the fixture in memory and carried on; its
 * `teardown()` then found nothing to compare and failed, correctly but on the
 * innocent run, naming nothing about the cause.
 *
 * Namespacing the file by the WORKSPACE — the devkit checkout the suite is
 * running from — makes that impossible to express: the only path this module can
 * produce in a given process is the one carrying THIS checkout's digest, so the
 * `rm` can only ever remove this workspace's fixture. Two worktrees are two
 * checkouts, so they are two files.
 *
 * The digest is the same construction Phase 2 gave Compose project names
 * (`start-stack`'s `deriveProjectName`): sha256 of the ABSOLUTE path, first 8
 * hex characters, prefixed by the basename so a human reading `$TMPDIR` can tell
 * whose fixture is whose. The basename alone would not do — two worktrees of one
 * repo routinely share a basename prefix, and Compose's directory-name default
 * is precisely the collision Phase 2 fixed.
 *
 * `TMPDIR` isolation stays worth doing (DE-4 keeps it as defence in depth, and
 * it also covers the scaffolds themselves). This is the half that protects a
 * developer who has not set it.
 */

import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEVKIT_ROOT } from './devkit-root.js';
import { acceptanceLane, type AcceptanceLane } from './lanes.js';

/** Characters that are safe in a temp-file name on every host the suite runs on. */
const UNSAFE_NAME_CHARS = /[^a-zA-Z0-9._-]+/g;

/** Hex characters of the sha256 kept — matches `start-stack`'s project-name digest. */
const WORKSPACE_DIGEST_LENGTH = 8;

/**
 * The fixture path for a given workspace root. Exported as a pure function so
 * the guard can prove two roots produce two paths without spawning two suites.
 *
 * Each lane gets a path of its own (`-shared`, `-private`), and a run outside
 * both lanes keeps the bare one. `setup()` and `teardown()` delete the fixture
 * whatever the run, and the lanes of one checkout run at once, beside any
 * single-file run started meanwhile: on one path, any of them would delete the
 * fixture another's files are about to read.
 */
export function sharedScaffoldsFixturePath(workspaceRoot: string, lane?: AcceptanceLane): string {
  const absolute = path.resolve(workspaceRoot);
  const digest = createHash('sha256')
    .update(absolute)
    .digest('hex')
    .slice(0, WORKSPACE_DIGEST_LENGTH);
  const label = path.basename(absolute).replace(UNSAFE_NAME_CHARS, '-');
  const suffix = lane === undefined ? '' : `-${lane}`;
  return path.join(tmpdir(), `cga-acceptance-shared-scaffolds-${label}-${digest}${suffix}.json`);
}

/**
 * Deterministic fixture path for THIS checkout — written by `global-setup.ts`,
 * read by `loadSharedScaffolds()`. Both resolve this module, so they cannot
 * disagree.
 */
export const SHARED_SCAFFOLDS_FIXTURE_PATH = sharedScaffoldsFixturePath(
  DEVKIT_ROOT,
  acceptanceLane(),
);
