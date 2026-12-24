/**
 * UNIT — the `setup-docker-compose` composite action, EXECUTED with stand-ins on PATH, without docker or the network:
 * it does nothing where the plugin already works, installs only a download that matches the pinned checksum, and keeps
 * both pin lines where renovate.json's manager captures them.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION = '.github/actions/setup-docker-compose/action.yml';
const text = readFileSync(path.join(DEVKIT_ROOT, ACTION), 'utf-8');
const step = (
  parseYaml(text) as { runs: { steps: { run: string; env: Record<string, string> }[] } }
).runs.steps[0]!;

const ASSET = 'the plugin';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// `docker compose` works once the marker exists; `sudo` stands in for the install into the system directory.
const STUBS: Record<string, string> = {
  docker: '[ -e "$SCRATCH/installed" ]',
  uname: 'echo "$ARCH"',
  curl: `echo "$*" >> "$SCRATCH/curl.log"; while [ "$1" != -o ]; do shift; done; printf '${ASSET}' > "$2"`,
  sha256sum: `exec node "$SCRATCH/sha256sum.mjs"`,
  sudo: 'echo "$*" > "$SCRATCH/installed"',
};
// macOS has no `sha256sum`: the same check of one `<digest>  <file>` line on stdin.
const SHA256SUM = `import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const [digest, file] = readFileSync(0, 'utf-8').trim().split('  ');
process.exit(createHash('sha256').update(readFileSync(file)).digest('hex') === digest ? 0 : 1);
`;

let scratch = '';
beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'setup-docker-compose-'));
  mkdirSync(path.join(scratch, 'bin'));
  writeFileSync(path.join(scratch, 'sha256sum.mjs'), SHA256SUM);
  for (const [name, body] of Object.entries(STUBS))
    writeFileSync(path.join(scratch, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const run = (env: Record<string, string> = {}) =>
  spawnSync('bash', ['-c', step.run], {
    encoding: 'utf-8',
    env: {
      PATH: `${path.join(scratch, 'bin')}:${process.env['PATH'] ?? ''}`,
      SCRATCH: scratch,
      RUNNER_TEMP: scratch,
      ARCH: 'aarch64',
      ...step.env,
      ...env,
    },
  });
const has = (file: string) => existsSync(path.join(scratch, file));

describe('setup-docker-compose', () => {
  it('downloads nothing where docker compose already works', () => {
    writeFileSync(path.join(scratch, 'installed'), '');
    expect(run().status).toBe(0);
    expect(has('curl.log')).toBe(false);
  });

  it('installs the pinned release when its checksum matches', () => {
    const r = run({ COMPOSE_SHA256: sha256(ASSET) });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(path.join(scratch, 'curl.log'), 'utf-8')).toContain(
      `/download/${step.env['COMPOSE_VERSION']}/docker-compose-linux-aarch64`,
    );
    expect(readFileSync(path.join(scratch, 'installed'), 'utf-8')).toContain(
      '/usr/local/lib/docker/cli-plugins/docker-compose',
    );
  });

  it('refuses a download that does not match, and an architecture with no pin', () => {
    expect(run().status).not.toBe(0);
    expect(has('curl.log')).toBe(true);
    expect(run({ ARCH: 'x86_64' }).status).toBe(1);
    expect(has('installed')).toBe(false);
  });

  it('keeps the version and the checksum where the Renovate manager captures both', () => {
    const { customManagers } = JSON.parse(
      readFileSync(path.join(DEVKIT_ROOT, 'renovate.json'), 'utf-8'),
    ) as {
      customManagers: {
        managerFilePatterns: string[];
        matchStrings: string[];
        datasourceTemplate: string;
      }[];
    };
    const managers = customManagers.filter((m) =>
      m.managerFilePatterns.some((p) => new RegExp(p.slice(1, -1)).test(ACTION)),
    );
    expect(managers).toHaveLength(1);
    expect(managers[0]!.datasourceTemplate).toBe('github-release-attachments');
    expect(new RegExp(managers[0]!.matchStrings[0]!).exec(text)?.groups).toEqual({
      currentValue: step.env['COMPOSE_VERSION'],
      currentDigest: step.env['COMPOSE_SHA256'],
    });
  });
});
