/**
 * gco-devkit#1099 — the allowance probe against REAL pnpm, in the shape of a
 * fresh scaffold: a workspace whose last `pnpm install` left
 * `node_modules/.pnpm-workspace-state-v1.json` behind.
 *
 * pnpm's optimistic repeat install compares that state file with the current
 * manifests and a fixed list of settings. `peerDependencyRules` is not on the
 * list, and neither is the lockfile being missing, so removing an allowance and
 * scrubbing the lockfile changed nothing pnpm 11.1.2 looks at: it printed
 * `Already up to date`, exited 0 and wrote no lockfile. The check failed
 * closed (exit 2) on every fresh scaffold. pnpm 11.28.11 instead writes the
 * installed lockfile back without resolving or checking peers, which only the
 * probe's fresh modules path gets past. The FakeIo suites cannot see this:
 * the shortcut lives in pnpm, behind the real `Io`.
 *
 * The fixture is offline: workspace packages only, injected so pnpm checks the
 * plugin's peer against the host version the app resolves.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import { runCheck } from '../src/check.js';
import { nodeIo } from '../src/node-io.js';

// The fixture runs the devkit root's pnpm, its `packageManager`. A scaffold pins
// its own (create-gco-app templates/root/package.json.eta), which can differ.
const devkitRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const packageManager = (
  JSON.parse(readFileSync(join(devkitRoot, 'package.json'), 'utf-8')) as { packageManager: string }
).packageManager;

const ALLOWANCE = "'@fx/plugin>@fx/host'";

function scaffold(hostVersion: string): string {
  const root = mkdtempSync(join(tmpdir(), 'gco-peer-probe-fixture-'));
  const write = (path: string, content: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  write(
    'package.json',
    JSON.stringify({ name: 'fx-root', version: '0.0.0', private: true, packageManager }),
  );
  write(
    'pnpm-workspace.yaml',
    [
      'packages:',
      '  - packages/*',
      'autoInstallPeers: false',
      'injectWorkspacePackages: true',
      'strictPeerDependencies: true',
      'peerDependencyRules:',
      '  allowedVersions:',
      `    ${ALLOWANCE}: '2'`,
      '',
    ].join('\n'),
  );
  write('packages/host/package.json', JSON.stringify({ name: '@fx/host', version: hostVersion }));
  write(
    'packages/plugin/package.json',
    JSON.stringify({
      name: '@fx/plugin',
      version: '1.0.0',
      peerDependencies: { '@fx/host': '^1.0.0' },
    }),
  );
  write(
    'packages/app/package.json',
    JSON.stringify({
      name: '@fx/app',
      version: '1.0.0',
      dependencies: { '@fx/plugin': 'workspace:*', '@fx/host': 'workspace:*' },
    }),
  );
  // A full install, as `create` runs: it writes the workspace state file the
  // optimistic repeat install reads.
  execFileSync('pnpm', ['install'], { cwd: root, stdio: 'pipe', timeout: 120_000 });
  return root;
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function check(hostVersion: string) {
  const root = scaffold(hostVersion);
  roots.push(root);
  const outcome = runCheck(root, { apply: false, skipRegistry: true }, nodeIo);
  const section = outcome.report.sections.find((s) => s.title.includes('allowedVersions'));
  return { outcome, entry: section?.entries.find((e) => e.key === '@fx/plugin>@fx/host') };
}

describe('the allowance probe re-resolves for real after a full install (gco-devkit#1099)', () => {
  it('grades a load-bearing allowance NEEDED instead of failing closed on a pnpm no-op', () => {
    const { outcome, entry } = check('2.0.0');
    expect(outcome.report.errors).toEqual([]);
    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('ERR_PNPM_PEER_DEP_ISSUES');
    expect(outcome.exitCode).toBe(0);
  }, 60_000);

  it('grades an allowance that suppresses nothing STALE, with resolution evidence', () => {
    const { outcome, entry } = check('1.5.0');
    expect(outcome.report.errors).toEqual([]);
    expect(entry?.verdict).toBe('STALE');
    expect(outcome.report.removable.allowedVersions).toEqual(['@fx/plugin>@fx/host']);
    expect(outcome.exitCode).toBe(1);
  }, 60_000);
});
