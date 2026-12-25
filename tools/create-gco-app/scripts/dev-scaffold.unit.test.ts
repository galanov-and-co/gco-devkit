import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { outsideAnyRepository, shellLine } from '../src/scaffold/outside-any-repository.js';
import {
  parseComponents,
  parseDevScaffoldArgs,
  readyMessage,
  regenerateDevScaffold,
  resolveDevOutDir,
} from './dev-scaffold.js';

// Isolation: the dev scaffold passes `seedWiki: false` to createProject so a
// throwaway `dev-app` is never written into the real corpus — even when a
// checkout is reachable via walk-up or GCO_WIKI_PATH. We still unset the env for
// the whole file as belt-and-suspenders; the dedicated "never seeds" test below
// re-sets it locally to prove the guard holds.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});

const generatedDirs: string[] = [];

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  await Promise.all(
    generatedDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('dev scaffold argument parsing', () => {
  it('defaults to a full-stack scaffold', () => {
    const config = parseDevScaffoldArgs([]);

    expect(config.projectName).toBe('dev-app');
    expect(config.outDir).toBe(resolveDevOutDir());
    expect(config.watch).toBe(false);
    expect(config.published).toBe(false);
    expect(config.components).toEqual({
      website: ['main'],
      worker: ['api'],
      go: ['server'],
      mobile: ['app'],
    });
    expect(config.databases).toEqual({
      d1: ['main'],
      postgres: [],
    });
  });

  it('parses published mode', () => {
    const config = parseDevScaffoldArgs(['--published']);

    expect(config.published).toBe(true);
  });

  it('parses explicit components as the whole component set', () => {
    const config = parseDevScaffoldArgs(['--', '--components', 'worker:api,worker:admin']);

    expect(config.components).toEqual({
      website: [],
      worker: ['api', 'admin'],
      go: [],
      mobile: [],
    });
    expect(config.databases).toEqual({ d1: [], postgres: [] });
  });

  it('supports root-only scaffold', () => {
    const config = parseDevScaffoldArgs(['--components', 'none']);

    expect(config.components).toEqual({
      website: [],
      worker: [],
      go: [],
      mobile: [],
    });
    expect(config.databases).toEqual({ d1: [], postgres: [] });
  });

  it('routes d1 and postgres into databases', () => {
    const { components, databases } = parseComponents('worker:api,d1:main,postgres:core');

    expect(components).toEqual({ website: [], worker: ['api'], go: [], mobile: [] });
    expect(databases).toEqual({ d1: ['main'], postgres: ['core'] });
  });

  it('rejects invalid component specs', () => {
    expect(() => parseComponents('api')).toThrow(/Invalid resource spec/);
    expect(() => parseComponents('unknown:api')).toThrow(/Invalid resource type/);
  });

  it('uses the fixed scaffolded dev app output path', () => {
    expect(resolveDevOutDir()).toMatch(/tools\/create-gco-app\/\.scaffolded-dev-app$/);
  });
});

describe('dev scaffold regeneration', () => {
  it('regenerates a worker-only scaffold into .scaffolded-dev-app', async () => {
    const outDir = resolveDevOutDir();
    generatedDirs.push(outDir);

    await regenerateDevScaffold({
      projectName: 'dev-app',
      outDir,
      components: {
        website: [],
        worker: ['api'],
        go: [],
        mobile: [],
      },
      databases: {
        d1: [],
        postgres: [],
      },
      watch: false,
      published: false,
    });

    expect(
      await exists(path.join(outDir, 'edge', 'workers', 'api', 'package.json')),
    ).toBe(true);
    // The worker serves the area of its own name.
    expect(await exists(path.join(outDir, 'packages', 'openapi', 'api.yaml'))).toBe(true);
    expect(await exists(path.join(outDir, 'website'))).toBe(false);
    expect(await exists(path.join(outDir, 'server'))).toBe(false);
    expect(await exists(path.join(outDir, 'e2e'))).toBe(true);
  });

  it('never seeds the wiki even when a checkout is reachable (seedWiki: false guard)', async () => {
    const outDir = resolveDevOutDir();
    generatedDirs.push(outDir);

    // A reachable wiki checkout (contains wiki/) that the seeder WOULD write into
    // if the guard were absent. Point GCO_WIKI_PATH at it for this test only.
    const checkout = await mkdtemp(path.join(tmpdir(), 'dev-scaffold-wiki-'));
    generatedDirs.push(checkout);
    await mkdir(path.join(checkout, 'wiki'), { recursive: true });
    process.env['GCO_WIKI_PATH'] = checkout;

    try {
      await regenerateDevScaffold({
        projectName: 'dev-app',
        outDir,
        components: { website: [], worker: ['api'], go: [], mobile: [] },
        databases: { d1: [], postgres: [] },
        watch: false,
        published: false,
      });

      // The guard must have prevented a `dev-app` section in the corpus.
      expect(await exists(path.join(checkout, 'wiki', 'dev-app'))).toBe(false);
    } finally {
      delete process.env['GCO_WIKI_PATH'];
    }
  });
});

describe('dev scaffold ready message', () => {
  // The dev app sits inside this checkout and is not a repository: a plain `pnpm install` there would let lefthook's
  // postinstall overwrite the checkout's shared hooks (gco-devkit#1037).
  it('names an install that finds no repository above the dev app', async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), 'dev-scaffold-ready-'));
    generatedDirs.push(outDir);
    const install = shellLine(outsideAnyRepository(outDir), 'pnpm install');

    for (const published of [true, false]) {
      const message = readyMessage({ outDir, published });
      expect(message).toContain(`\`(cd ${path.relative(process.cwd(), outDir)} && ${install})\``);
      expect(message).not.toMatch(/&& pnpm install/);
    }
  });

  // The line is typed later, in a shell of its own; a value passed to this process, such as an `http.extraheader`
  // token, must not be printed.
  it('prints none of the config passed to the scaffold', async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), 'dev-scaffold-ready-'));
    generatedDirs.push(outDir);
    try {
      vi.stubEnv('GIT_CONFIG_PARAMETERS', "'http.extraheader'='AUTHORIZATION: bearer passed-secret'");
      vi.stubEnv('GIT_CONFIG_COUNT', undefined);
      const message = readyMessage({ outDir, published: true });
      expect(message).not.toContain('passed-secret');
      expect(message).not.toContain('http.extraheader');
      expect(message).toContain('-u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT GIT_CEILING_DIRECTORIES=');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // The README and wiki recipes run their next command from where this one was typed, so the printed line must
  // leave the shell where it was.
  it('names a command that leaves the shell in the directory it was typed in', async () => {
    const outDir = await mkdtemp(path.join(tmpdir(), 'dev-scaffold-ready-'));
    generatedDirs.push(outDir);
    const command = /`([^`]+)`/.exec(readyMessage({ outDir, published: true }))?.[1] ?? '';
    const probe = command.replace(/ pnpm install\)$/, ' true)');
    expect(probe).not.toBe(command);

    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `${probe} && pwd`], { cwd: process.cwd() });
    expect(stdout.trim()).toBe(process.cwd());
  });
});
