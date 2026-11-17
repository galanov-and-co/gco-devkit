import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { GOOSE_VERSION, GOOSE_VERSION_FILE, readGooseVersion, resolveGoose, type Probe } from '../src/goose.js';

const PINNED_RUN = ['go', 'run', `github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`];
const GOOSE_PATH = '/opt/test/bin/goose';
const INSTALL =
  'Install goose: https://pressly.github.io/goose/installation/\n' +
  `  or run:  go install github.com/pressly/goose/v3/cmd/goose@${GOOSE_VERSION}`;

/** A machine with `goose --version` printing `goose`, or no goose when null, and go present or not. */
function machine(goose: string | null, go: boolean): { probe: Probe; probed: string[] } {
  const probed: string[] = [];
  const probe: Probe = (cmd, args) => {
    probed.push(`${cmd} ${args.join(' ')}`);
    if (cmd === 'goose') return goose;
    if (cmd === 'go') return go ? 'go version go1.26.2 linux/amd64\n' : null;
    return null;
  };
  return { probe, probed };
}

function resolve(goose: string | null, go: boolean): { cmd?: string[]; error?: string; notes: string[] } {
  const notes: string[] = [];
  try {
    return { cmd: resolveGoose(machine(goose, go).probe, (m) => notes.push(m), () => GOOSE_PATH), notes };
  } catch (err) {
    return { error: (err as Error).message, notes };
  }
}

describe('the goose version file', () => {
  it('is the package root goose-version, the one file the package publishes its pin in', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    expect(GOOSE_VERSION_FILE).toBe(path.join(root, 'goose-version'));
    expect(readFileSync(GOOSE_VERSION_FILE, 'utf-8')).toBe(`${GOOSE_VERSION}\n`);
    expect(GOOSE_VERSION).toMatch(/^v\d+\.\d+\.\d+$/);
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf-8')) as { files: string[] };
    expect(pkg.files, 'published with the package').toContain('goose-version');
  });

  it('refuses anything but one vX.Y.Z version, by the file', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'goose-version-'));
    try {
      const file = path.join(dir, 'goose-version');
      writeFileSync(file, 'v3.29.0\n');
      expect(readGooseVersion(file)).toBe('v3.29.0');
      for (const content of ['', '3.29.0\n', 'v3.29\n', 'v3.29.0-rc.1\n', 'v3.29.0\nv3.28.0\n']) {
        writeFileSync(file, content);
        expect(() => readGooseVersion(file), JSON.stringify(content)).toThrow(
          `${file} holds ${JSON.stringify(content.trim())}, not one goose version (vX.Y.Z)`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveGoose', () => {
  it('runs goose from PATH when it is the pinned version, without go', () => {
    expect(resolve(`goose version: ${GOOSE_VERSION}\n`, false)).toEqual({ cmd: ['goose'], notes: [] });
    const { probe, probed } = machine(`goose version: ${GOOSE_VERSION}\n`, true);
    expect(resolveGoose(probe, () => undefined)).toEqual(['goose']);
    expect(probed).toEqual(['goose --version']);
  });

  it('passes over a PATH goose at another version for the pinned one through go run, naming where it is', () => {
    const nearMisses = [`${GOOSE_VERSION}0`, `${GOOSE_VERSION}-rc.1`];
    for (const reported of [
      'goose version: v3.24.0\n',
      'goose version: v3.27.1\n',
      ...nearMisses.map((v) => `goose version: ${v}\n`),
      'goose version: (devel)\n',
      '',
    ]) {
      const shown = /v\d+\.\d+\.\d+\S*/.exec(reported)?.[0] ?? 'an unknown version';
      expect(resolve(reported, true), JSON.stringify(reported)).toEqual({
        cmd: PINNED_RUN,
        notes: [`goose on PATH (${GOOSE_PATH}) is ${shown}, not ${GOOSE_VERSION}: running ${GOOSE_VERSION} through go run`],
      });
    }
  });

  it('runs the pinned version through go run when there is no goose on PATH', () => {
    expect(resolve(null, true)).toEqual({ cmd: PINNED_RUN, notes: [] });
  });

  it('refuses a PATH goose at another version when go cannot run the pin, naming both, its path and the pin file', () => {
    for (const other of ['v3.24.0', `${GOOSE_VERSION}0`, `${GOOSE_VERSION}-rc.1`]) {
      expect(resolve(`goose version: ${other}\n`, false).error, other).toBe(
        `goose on PATH (${GOOSE_PATH}) is ${other}, not ${GOOSE_VERSION}, the version this postgres-migrate pins in ` +
          `${GOOSE_VERSION_FILE}, and go is not available to run ${GOOSE_VERSION}.\n` +
          INSTALL,
      );
    }
  });

  it('refuses when neither goose nor go is available', () => {
    expect(resolve(null, false).error).toBe('goose is not installed and go is not available.\n' + INSTALL);
  });
});
