/**
 * A frontend's scripts and its memoized prerequisite build, for the run files
 * that check one shared-scaffold frontend: `run-frontend-checks` and
 * `run-frontend-visual`.
 */

import path from 'node:path';

import { runCommand, type CommandResult } from './exec.js';
import type { GeneratedScaffold } from './generate.js';
import { frontendDir } from './run.js';

/** {@link feScript}'s options: the `package.json` script, and how to run it. */
export interface FeScriptOptions {
  readonly script: string;
  readonly args?: readonly string[];
  readonly timeout?: number;
  readonly env?: Record<string, string>;
}

/** Run a frontend `package.json` script; never throws. */
export function feScript(
  scaffold: GeneratedScaffold,
  name: string,
  { script, args = [], timeout = 8 * 60_000, env = {} }: FeScriptOptions,
): Promise<CommandResult> {
  return runCommand('pnpm', ['run', script, ...args], {
    cwd: path.join(scaffold.projectDir, frontendDir(name)),
    timeout,
    env,
  });
}

/**
 * Build the frontend once — many checks (a11y, seo, test:build, vrt) need
 * `dist/`. Returns the `ensureBuilt` a file's per-instance `describe` calls;
 * each call of this makes a new memo, so one per instance per file.
 *
 * The Astro build is deterministic against an unmutated shared scaffold, so
 * every build after the first is duplicated work, not coverage. A file whose
 * rows assert on the build itself (the `build` positive) does not route it
 * through here: it is an assertion about the build, not a prerequisite for one.
 *
 * Lazily initialised, not a `beforeAll`. A `beforeAll` runs even when every
 * `it` in the `describe` is skipped, so a gate-skipped host would pay a full
 * Astro build — measured at 13.7 s cold and 4.2 s warm — to produce nothing,
 * and a later instance whose battery registers no caller pays nothing either.
 *
 * The memo caches the REJECTION as well, deliberately diverging from the
 * house pattern at `harness/workspace.ts:229-237`, which clears its memo on
 * failure. That pattern guards a transient `$TMPDIR` operation, where a
 * retry can legitimately succeed. This is deterministic in-process work: a
 * broken build fails identically every time, so a cleared memo would buy
 * one identical failure per caller instead of one. A build that HANGS rather
 * than failing fast pays the 8-minute timeout on each of them — that is the
 * case this guards, in the phase whose whole purpose is runtime.
 */
export function frontendBuildOnce(
  getScaffold: () => GeneratedScaffold,
  name: string,
): () => Promise<void> {
  let buildOnce: Promise<void> | undefined;
  return () => {
    buildOnce ??= (async () => {
      const result = await feScript(getScaffold(), name, { script: 'build', timeout: 8 * 60_000 });
      if (result.exitCode !== 0) {
        throw new Error(
          `frontend ${name} build (prerequisite) failed:\n` + result.output.slice(-2500),
        );
      }
    })();
    return buildOnce;
  };
}
