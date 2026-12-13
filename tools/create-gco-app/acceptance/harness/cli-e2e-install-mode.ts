/**
 * The mode of cli.e2e's install-and-tsc proof (`src/cli.e2e.test.ts`): it installs from the registry on a release PR.
 *
 * - `registry`, on create-gco-app's release PR: the single `create` a consumer runs, with its install, from the
 *   registry, inside an enclosing repository. That PR's catalog pins are the ones the release gate holds equal to the
 *   workspace, so it is the one PR whose registry install proves what the release ships. Its marker
 *   (`REGISTRY_MARKER_VARIABLE`) is the evidence the release gate reads.
 * - `linked`, everywhere else: `create --no-install --no-git` outside any repository, `dev use-local-deps`, then the
 *   install. A catalog that moves a third-party major with a first-party package's peers would otherwise be red on
 *   every PR until that package's release is pinned.
 *
 * The head ref comes from `GITHUB_HEAD_REF`, which Actions sets on a `pull_request` run alone. A developer runs the
 * registry mode with `GCO_CLI_E2E_INSTALL=registry`; any other non-empty value is refused, so nothing but the head ref
 * selects the mode on the release PR.
 */

import { RELEASE_BRANCH } from '../../scripts/release-gate.mjs';

export type CliE2eInstallMode = 'linked' | 'registry';

export const INSTALL_MODE_VARIABLE = 'GCO_CLI_E2E_INSTALL';

/**
 * The file the registry path writes once its install and tsc have passed, named by this variable; the shard's evidence
 * step in `devkit-ci.yml` asserts it. Unset, nothing is written.
 */
export const REGISTRY_MARKER_VARIABLE = 'GCO_CLI_E2E_REGISTRY_MARKER';

export function cliE2eInstallMode(env: Record<string, string | undefined>): CliE2eInstallMode {
  const forced = env[INSTALL_MODE_VARIABLE];
  if (forced === 'registry') return 'registry';
  if (forced !== undefined && forced !== '') {
    throw new Error(`${INSTALL_MODE_VARIABLE} is "${forced}"; the only value it takes is "registry"`);
  }
  return env['GITHUB_HEAD_REF'] === RELEASE_BRANCH ? 'registry' : 'linked';
}
