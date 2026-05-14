import { rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, afterEach } from 'vitest';
import {
  parseComponents,
  parseDevScaffoldArgs,
  regenerateDevScaffold,
  resolveDevOutDir,
} from './dev-scaffold.js';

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
    expect(config.includeE2e).toBe(true);
    expect(config.watch).toBe(false);
    expect(config.published).toBe(false);
    expect(config.components).toEqual({
      frontend: ['main'],
      worker: ['api'],
      go: ['api'],
      d1: ['main'],
    });
  });

  it('parses published mode', () => {
    const config = parseDevScaffoldArgs(['--published']);

    expect(config.published).toBe(true);
  });

  it('parses explicit components as the whole component set', () => {
    const config = parseDevScaffoldArgs(['--', '--components', 'worker:api,worker:admin']);

    expect(config.components).toEqual({
      frontend: [],
      worker: ['api', 'admin'],
      go: [],
      d1: [],
    });
  });

  it('supports root-only scaffold without e2e', () => {
    const config = parseDevScaffoldArgs(['--components', 'none', '--no-e2e']);

    expect(config.components).toEqual({
      frontend: [],
      worker: [],
      go: [],
      d1: [],
    });
    expect(config.includeE2e).toBe(false);
  });

  it('rejects invalid component specs', () => {
    expect(() => parseComponents('api')).toThrow(/Invalid component spec/);
    expect(() => parseComponents('unknown:api')).toThrow(/Invalid component type/);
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
        frontend: [],
        worker: ['api'],
        go: [],
        d1: [],
      },
      includeE2e: false,
      watch: false,
      published: false,
    });

    expect(
      await exists(path.join(outDir, 'edge', 'workers', 'api', 'package.json')),
    ).toBe(true);
    expect(await exists(path.join(outDir, 'frontend'))).toBe(false);
    expect(await exists(path.join(outDir, 'server'))).toBe(false);
    expect(await exists(path.join(outDir, 'e2e'))).toBe(false);
  });
});
