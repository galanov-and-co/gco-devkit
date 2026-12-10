/**
 * The read sets negatives declare: the paths each check reads, which is all its
 * copy has to hold (`ReadSet` in `workspace.ts`).
 *
 * Only checks that run no installed node tool take one. Every `node_modules` is
 * left out of a read-set copy, and a check that runs an installed tool needs root
 * `node_modules`, which is about 98% of a scaffold's entries: what a trimmed copy
 * of the rest would save is not worth a read set to keep in step. One exception:
 * a tool that reads no `node_modules` itself may run from the shared scaffold's
 * `node_modules/.bin`, put on `PATH` (the `deps:overrides:check` negative).
 *
 * Each read set says why each path is in it. A path a check reads that the set
 * leaves out makes the check fail for that reason instead of the mutation's, so
 * every negative that takes one pins its finding, never only a non-zero exit.
 *
 * None of these copies holds `node_modules`. They rely on the suite running under
 * `pnpm exec vitest`, which exports `pnpm_config_verify_deps_before_run=false`;
 * launched another way, `pnpm run` in such a copy installs it first.
 */

import { goDir, workerDir } from './run.js';
import type { ReadSet } from './workspace.js';

/**
 * Everything but `node_modules`, at any depth. For a check that reads the whole
 * tree outside the installed one: semgrep, whose `.semgrepignore` already skips
 * `node_modules`, a git history that commits every unignored file, or a copy that
 * is installed or only inspected afterwards.
 */
export const WITHOUT_NODE_MODULES: ReadSet = ['.'];

/**
 * `deps:maturity-gate:check` is `node scripts/check-maturity-gate.mjs`, which
 * imports only node builtins and reads `pnpm-workspace.yaml`; `pnpm run` reads the
 * script from `package.json`.
 */
export const MATURITY_GATE: ReadSet = [
  'package.json',
  'pnpm-workspace.yaml',
  'scripts/check-maturity-gate.mjs',
];

/**
 * `scan:osv` runs osv-scanner `--recursive ./ --config=./osv-scanner.toml` in a
 * container. It extracts packages only from the pnpm lockfile and each Go
 * service's module files (`go.mod`, with its `go.sum`): without them the Go half
 * of the scan disappears with no error. Its walk skips `node_modules`, so a copy
 * of this set reports what the whole scaffold does. The ledger-firing check reads
 * `osv-scanner.toml` too. `pnpm run` reads `package.json`.
 */
export function osvScan(components: readonly { type: string; name: string }[]): ReadSet {
  return [
    'package.json',
    'pnpm-lock.yaml',
    'osv-scanner.toml',
    ...components
      .filter((c) => c.type === 'go')
      .flatMap((c) => [`${goDir(c.name)}/go.mod`, `${goDir(c.name)}/go.sum`]),
  ];
}

/**
 * The secret-scan NEGATIVE's history: gitleaks reads the repository and its
 * config, `<target>/.gitleaks.toml`, whose allowlist decides that the planted
 * `.env.example` fixture is not a finding; `pnpm run` reads `package.json`. No
 * `.gitignore`: the fixtures are staged by name, and the two files above are all
 * `initGitHistory` has to commit. The positive keeps {@link WITHOUT_NODE_MODULES}:
 * its claim is that the scaffold's own committed tree is clean, which only the
 * whole tree can show.
 */
export const SECRET_HISTORY_NEGATIVE: ReadSet = ['package.json', '.gitleaks.toml'];

/** `make fmt-check` and `make lint` read only the Go service's own module. */
export function goComponent(name: string): ReadSet {
  return [goDir(name)];
}

/**
 * `gco-doctor --rule binding-parity` on a Durable Object host and its callers: the manifest, each worker's
 * `wrangler.toml` (its bindings region, and the script name a bound worker deploys as) and `src/worker.generated.ts`,
 * and the host's classes module, `src/classes.generated.ts`. gco-doctor reads no `node_modules`, so it runs from the
 * shared scaffold's `node_modules/.bin`.
 */
export function bindingParity(hostName: string): ReadSet {
  return [
    '.gco.spec.json',
    'edge/workers/*/wrangler.toml',
    'edge/workers/*/src/worker.generated.ts',
    `${workerDir(hostName)}/src/classes.generated.ts`,
  ];
}

/**
 * One website's image build, in a workspace `prepareLiveStack` has prepared:
 * Compose reads `compose.yaml` and the acceptance overlay; the build reads
 * `.dockerignore` and the sources its Dockerfile `COPY`s: the workspace
 * manifests and lockfile, `packages/` (copied when the scaffold has a worker or
 * Go service), `.gco.spec.json`, `i18n/` and the website's own directory, which
 * holds the overlay Dockerfile. When the run links devkit packages
 * (`vendored`), the overlay also copies `.devkit-vendored/`.
 */
export function websiteImage(websiteDir: string, opts: { vendored: boolean }): ReadSet {
  return [
    'compose.yaml',
    'compose.acceptance.yaml',
    '.dockerignore',
    'pnpm-workspace.yaml',
    'package.json',
    'pnpm-lock.yaml',
    'packages',
    '.gco.spec.json',
    'i18n',
    ...(opts.vendored ? ['.devkit-vendored'] : []),
    websiteDir,
  ];
}
