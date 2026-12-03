// A fixture for `inventory.unit.test.ts`: a test named by cli.e2e's install mode, as `src/cli.e2e.test.ts` names its
// install proof.
import { expect, it } from 'vitest';
import { cliE2eInstallMode } from '../../harness/cli-e2e-install-mode.js';

it(`installs (${cliE2eInstallMode(process.env)})`, () => {
  expect(true).toBe(true);
});
