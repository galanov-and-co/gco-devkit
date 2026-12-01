/**
 * UNIT — the mode cli.e2e's install-and-tsc proof runs in (decision 82): from the registry on create-gco-app's release
 * PR, linked to the checkout everywhere else.
 */

import { describe, expect, it } from 'vitest';
import { RELEASE_BRANCH } from '../../scripts/release-gate.mjs';
import { cliE2eInstallMode, INSTALL_MODE_VARIABLE } from './cli-e2e-install-mode.js';

describe('cliE2eInstallMode', () => {
  it("installs from the registry on create-gco-app's release PR, the head ref the release gate reads", () => {
    expect(cliE2eInstallMode({ GITHUB_HEAD_REF: RELEASE_BRANCH })).toBe('registry');
  });

  it('links the checkout on any other head, on a push, and off CI', () => {
    for (const env of [
      { GITHUB_HEAD_REF: 'feat/do-57-formatjs-majors' },
      { GITHUB_HEAD_REF: `${RELEASE_BRANCH}-copy` },
      { GITHUB_HEAD_REF: 'release-please--branches--main--components--i18n' },
      { GITHUB_HEAD_REF: '' },
      {},
    ]) {
      expect(cliE2eInstallMode(env), JSON.stringify(env)).toBe('linked');
    }
  });

  it(`installs from the registry anywhere when ${INSTALL_MODE_VARIABLE}=registry, as a developer runs it`, () => {
    expect(cliE2eInstallMode({ [INSTALL_MODE_VARIABLE]: 'registry' })).toBe('registry');
    expect(cliE2eInstallMode({ [INSTALL_MODE_VARIABLE]: 'registry', GITHUB_HEAD_REF: 'feat/x' })).toBe('registry');
    expect(cliE2eInstallMode({ [INSTALL_MODE_VARIABLE]: '', GITHUB_HEAD_REF: 'feat/x' })).toBe('linked');
  });

  it(`refuses any other ${INSTALL_MODE_VARIABLE} value rather than guess, so the release PR cannot be linked by it`, () => {
    for (const value of ['linked', 'Registry', 'yes']) {
      expect(() => cliE2eInstallMode({ [INSTALL_MODE_VARIABLE]: value, GITHUB_HEAD_REF: RELEASE_BRANCH }), value).toThrow(
        INSTALL_MODE_VARIABLE,
      );
    }
  });
});
