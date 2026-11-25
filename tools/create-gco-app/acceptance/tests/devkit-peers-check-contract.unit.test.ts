/**
 * UNIT — a scaffold's CI runs `pnpm peers check` after its install (gco-devkit#1558).
 *
 * A `--frozen-lockfile` install exits 0 on an unmet peer and prints nothing; `pnpm peers check` exits 1 on it. So the
 * doctor reusable, which every scaffold's CI calls, runs the check as the step right after its install, for every
 * caller.
 *
 * Nothing here reads a generated scaffold: the reusable is read from this checkout.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const REUSABLE = path.join(DEVKIT_ROOT, '.github/workflows/gco-doctor.yml');

interface Step {
  readonly name?: string;
  readonly run?: string;
}

describe('the peer check in a scaffold’s CI', () => {
  it('runs `pnpm peers check` as the step right after Install dependencies, for every caller', async () => {
    const reusable = parseYaml(await readFile(REUSABLE, 'utf8')) as { jobs: { doctor: { steps: Step[] } } };
    const steps = reusable.jobs.doctor.steps;
    const install = steps.findIndex((step) => step.name === 'Install dependencies');
    expect(steps[install]?.run).toBe('pnpm install --frozen-lockfile');
    expect(steps[install + 1]).toEqual({ name: 'Peer dependency check', run: 'pnpm peers check' });
  });
});
