/**
 * The options for a `pnpm install` in a scaffold that is not a repository: no repository is discoverable from `dir`,
 * so lefthook's postinstall cannot overwrite the hooks of one enclosing it (gco-devkit#1037). The scaffolds are made
 * with `git: false` under `$TMPDIR`, which a local run may place inside a checkout.
 *
 * Its own module, not `exec.ts`: `exec.unit.test.ts` runs `exec.ts` under plain node, which resolves no `.js`
 * import to its `.ts` source.
 */

import { outsideAnyRepository } from '../../src/scaffold/outside-any-repository.js';
import type { RunOptions } from './exec.js';

export function outsideAnyRepositoryOptions(dir: string): Pick<RunOptions, 'env' | 'unsetEnv'> {
  const { set, unset } = outsideAnyRepository(dir);
  return { env: { ...set }, unsetEnv: (name) => unset.includes(name) };
}
