/**
 * The acceptance SSR row's list of the packages `mode:ssr` declares, held to the switch's own list.
 *
 * The row (`acceptance/tests/run-frontend-modes.acceptance.test.ts`) cannot import the template's
 * `scripts/dependency-install.ts`: the acceptance runner transforms it under the website template's tsconfig, which
 * extends a preset only a generated project resolves. This test runs in `parity/`, where that import works.
 */
import { describe, expect, it } from 'vitest';

import { SSR_PACKAGES } from '../acceptance/harness/ssr-packages.js';
import { getDependencyChanges, parseDependencySpec } from '../templates/components/website/scripts/dependency-install.js';

describe('SSR_PACKAGES', () => {
  it('names exactly what getDependencyChanges installs in SSR mode', () => {
    const installed = getDependencyChanges('ssr').install.map((spec) => parseDependencySpec(spec).name);
    expect([...SSR_PACKAGES].sort()).toEqual(installed.sort());
  });
});
