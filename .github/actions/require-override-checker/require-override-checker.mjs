// Stops `check-stale-overrides --apply` on a version whose peer probe can grade a load-bearing allowance STALE.
// 3.0.2 fixed the probe (gco-devkit#1099). With CI now running on the removal pull request (gco-devkit#1468), such a
// removal can pass every required check, because a frozen install does not check peers.

import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

const MINIMUM = [3, 0, 2];
const PACKAGE_JSON = 'node_modules/@galanov-and-co/check-stale-overrides/package.json';

/** A plain release at or above the floor. A prerelease or anything unparsable is refused. */
const meetsFloor = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version));
  if (!match) return false;
  for (const [index, floor] of MINIMUM.entries()) {
    const part = Number(match[index + 1]);
    if (part !== floor) return part > floor;
  }
  return true;
};

/**
 * @param {string} workspace the checkout, after install
 * @returns {Promise<string>} the installed version
 */
export const requireOverrideChecker = async (workspace) => {
  const manifest = await readFile(path.join(workspace, PACKAGE_JSON), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => undefined);
  const version = manifest?.version;
  if (!meetsFloor(version)) {
    throw new Error(
      `check-stale-overrides ${version ?? '(unreadable)'} is below ${MINIMUM.join('.')}, whose peer probe can grade a ` +
        'needed allowance STALE. Nothing was removed. Update the package, then re-run.',
    );
  }
  return version;
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { GITHUB_WORKSPACE } = process.env;
  if (!GITHUB_WORKSPACE) throw new Error('GITHUB_WORKSPACE is required');
  try {
    const version = await requireOverrideChecker(GITHUB_WORKSPACE);
    console.log(`check-stale-overrides ${version}`);
    writeOutputs({ version });
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
