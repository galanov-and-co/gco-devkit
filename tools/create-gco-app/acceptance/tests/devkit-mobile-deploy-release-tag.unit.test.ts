/**
 * UNIT — `gco-mobile-deploy.yml` builds a released version from a `main` dispatch (`portfolio/rules/secrets.md` §7).
 * Its lanes read the Expo token from a `prod` environment that takes deploys from `main` alone, so a dispatch on the
 * release tag is refused there. A `main` dispatch names the tag in the `release-tag` input, and both lanes check out
 * that tag rather than `main`'s head. With the input empty, the checkout stays on the dispatch ref, as before.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const FILE = path.join(DEVKIT_ROOT, '.github', 'workflows', 'gco-mobile-deploy.yml');
const LANES = ['store-release', 'ota-update'] as const;
const CHECKOUT_REF = "${{ inputs.release-tag && format('refs/tags/{0}', inputs.release-tag) || '' }}";
const GUARD = 'Refuse a release tag of another version or off main';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}
interface Workflow {
  on: { workflow_call: { inputs: Record<string, Record<string, unknown>> } };
  jobs: Record<string, { steps: Step[] }>;
}

const workflow = parseYaml(readFileSync(FILE, 'utf-8')) as Workflow;

/**
 * The guard's script run as the runner runs it, with the inputs it reads, and a `gh` on PATH that answers the compare
 * API with `compare` and records its arguments.
 */
function guard(lane: string, releaseTag: string, version: string, compare = 'identical') {
  const step = workflow.jobs[lane]?.steps.find((s) => s.name === GUARD);
  const bin = mkdtempSync(path.join(tmpdir(), 'mobile-deploy-gh-'));
  const calls = path.join(bin, 'calls');
  writeFileSync(path.join(bin, 'gh'), `#!/bin/bash\necho "$*" >> '${calls}'\necho '${compare}'\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  const result = spawnSync('bash', ['-e', '-c', step?.run ?? 'exit 99'], {
    env: {
      PATH: `${bin}:${process.env['PATH']}`,
      RELEASE_TAG: releaseTag,
      VERSION: version,
      GITHUB_REPOSITORY: 'galanov-and-co/app',
    },
    encoding: 'utf-8',
  });
  let ghCalls = '';
  try {
    ghCalls = readFileSync(calls, 'utf-8');
  } catch {
    // no call made
  }
  return { ...result, ghCalls };
}

describe('gco-mobile-deploy builds the release tag a main dispatch names', () => {
  it('declares an optional string release-tag input, empty by default', () => {
    expect(workflow.on.workflow_call.inputs['release-tag']).toMatchObject({
      required: false,
      type: 'string',
      default: '',
    });
  });

  it.each(LANES)('%s checks out the named tag, or the dispatch ref when none is named', (lane) => {
    const steps = workflow.jobs[lane]?.steps ?? [];
    const checkouts = steps.filter((s) => (s.uses ?? '').startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0]?.with?.['ref']).toBe(CHECKOUT_REF);
    // The guard runs before the checkout, so a mismatched tag builds nothing.
    const at = (name?: string) => steps.findIndex((s) => s.name === name);
    expect(at(GUARD)).toBeGreaterThanOrEqual(0);
    expect(at(GUARD)).toBeLessThan(at(checkouts[0]?.name));
    expect(steps[at(GUARD)]?.env).toEqual({
      RELEASE_TAG: '${{ inputs.release-tag }}',
      VERSION: '${{ inputs.version }}',
      GH_TOKEN: '${{ github.token }}',
    });
  });

  it.each(LANES)('%s: the guard passes the version\'s tag and no tag, and refuses another', (lane) => {
    expect(guard(lane, 'mobile-app-v1.4.5', '1.4.5').status).toBe(0);
    expect(guard(lane, '', '1.4.5').status).toBe(0);
    const other = guard(lane, 'mobile-app-v1.4.4', '1.4.5');
    expect(other.status).not.toBe(0);
    expect(other.stdout).toContain('::error::');
    // A suffix match alone would take `…-v11.4.5` for 1.4.5.
    expect(guard(lane, 'mobile-app-v11.4.5', '1.4.5').status).not.toBe(0);
  });

  it.each(LANES)('%s: the guard refuses a tag whose commit is not on main', (lane) => {
    for (const compare of ['behind', 'identical']) {
      const ok = guard(lane, 'mobile-app-v1.4.5', '1.4.5', compare);
      expect(ok.status).toBe(0);
      expect(ok.ghCalls).toContain('repos/galanov-and-co/app/compare/main...refs/tags/mobile-app-v1.4.5');
    }
    for (const compare of ['ahead', 'diverged', '']) {
      const off = guard(lane, 'mobile-app-v1.4.5', '1.4.5', compare);
      expect(off.status).not.toBe(0);
      expect(off.stdout).toContain('is not on main');
    }
    // No tag named: the dispatch ref is built, and the API is not asked.
    expect(guard(lane, '', '1.4.5', 'diverged').ghCalls).toBe('');
  });
});
