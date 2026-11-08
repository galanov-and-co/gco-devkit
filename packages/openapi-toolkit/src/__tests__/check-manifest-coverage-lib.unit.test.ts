import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  discoverWorkersServices,
  discoverGoServices,
  hasMakefileTarget,
  isGoServicePath,
  isWorkerServicePath,
  hasOpenApiCodegenTarget,
  loadComponentPaths,
  checkCoverage,
} from '../check-manifest-coverage-lib.js';

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-check-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeTmp(relPath: string, content: string): string {
  const fullPath = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

/**
 * Write a valid config.yaml with two api-bearing components and one calls-only
 * component. Stub spec files are written under openapiDir.
 */
function writeConfig(openapiDir: string, configContent?: string): string {
  fs.mkdirSync(openapiDir, { recursive: true });
  fs.writeFileSync(path.join(openapiDir, 'server.yaml'), "openapi: '3.0.0'\n");
  fs.writeFileSync(path.join(openapiDir, 'edge.yaml'), "openapi: '3.0.0'\n");

  const content =
    configContent ??
    `
components:
  - name: backend-api
    path: server/api
    api:
      openapi: server.yaml
      prefix: /api

  - name: workers-api
    path: edge/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge

  - name: frontend
    path: frontend
    calls: [backend-api, workers-api]
`.trim();

  const configPath = path.join(openapiDir, 'config.yaml');
  fs.writeFileSync(configPath, content, 'utf8');
  return configPath;
}

// ---------------------------------------------------------------------------
// hasMakefileTarget
// ---------------------------------------------------------------------------

describe('hasMakefileTarget', () => {
  test('returns true for exact target match', () => {
    const content = `openapi-codegen:\n\trun stuff\n`;
    expect(hasMakefileTarget(content, 'openapi-codegen')).toBe(true);
  });

  test('returns true when target has dependencies', () => {
    const content = `my-target: dep1 dep2\n\tdo something\n`;
    expect(hasMakefileTarget(content, 'my-target')).toBe(true);
  });

  test('returns false when target does not exist', () => {
    const content = `build:\n\tgo build\n`;
    expect(hasMakefileTarget(content, 'openapi-codegen')).toBe(false);
  });

  test('returns false for partial name match', () => {
    const content = `openapi-codegen-check:\n\t...\n`;
    expect(hasMakefileTarget(content, 'openapi-codegen')).toBe(false);
  });

  test('handles target names with special regex characters', () => {
    const content = `openapi.codegen:\n\t...\n`;
    expect(hasMakefileTarget(content, 'openapi.codegen')).toBe(true);
    expect(hasMakefileTarget(content, 'openapiXcodegen')).toBe(false);
  });

  test('returns false for empty content', () => {
    expect(hasMakefileTarget('', 'openapi-codegen')).toBe(false);
  });

  test('finds each target of a multi-target rule', () => {
    const content = `openapi-codegen openapi-codegen-check: deps\n\t@true\n`;
    expect(hasMakefileTarget(content, 'openapi-codegen')).toBe(true);
    expect(hasMakefileTarget(content, 'openapi-codegen-check')).toBe(true);
  });

  test('ignores a variable assignment and a recipe line', () => {
    const content = `openapi-codegen := yes\nopenapi-codegen ?= no\nbuild:\n\topenapi-codegen: not a rule\n`;
    expect(hasMakefileTarget(content, 'openapi-codegen')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// hasOpenApiCodegenTarget
// ---------------------------------------------------------------------------

describe('hasOpenApiCodegenTarget', () => {
  test('returns true when Makefile has openapi-codegen target', () => {
    const content = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(true);
  });

  test('returns true when target has dependencies', () => {
    const content = `openapi-codegen: fmt\n\toapi-codegen ...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(true);
  });

  test('returns false when Makefile has no openapi-codegen target', () => {
    const content = `.PHONY: build\nbuild:\n\tgo build ./...\n`;
    expect(hasOpenApiCodegenTarget(content)).toBe(false);
  });

  test('returns false when openapi-codegen only appears in a comment', () => {
    const content = `# openapi-codegen: run this to generate\nbuild:\n\tgo build\n`;
    // It's in a comment, not a target line — the regex matches start of line
    // A comment line starts with # so ^openapi-codegen wouldn't match
    expect(hasOpenApiCodegenTarget(content)).toBe(false);
  });

  test('returns false for empty makefile', () => {
    expect(hasOpenApiCodegenTarget('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// discoverWorkersServices
// ---------------------------------------------------------------------------

describe('discoverWorkersServices', () => {
  test('finds workers service with openapi:codegen script', () => {
    const pkg = JSON.stringify({
      name: 'workers-api-template',
      scripts: {
        'openapi:codegen': 'node scripts/orval-codegen.mjs',
        build: 'tsc',
      },
    });
    writeTmp('edge/workers/api/package.json', pkg);
    const workersRoot = path.join(tmpDir, 'edge/workers');
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual(['edge/workers/api']);
  });

  test('ignores workers service without openapi:codegen script', () => {
    const pkg = JSON.stringify({
      name: 'workers-other',
      scripts: { build: 'tsc' },
    });
    writeTmp('edge/workers/other/package.json', pkg);
    const workersRoot = path.join(tmpDir, 'edge/workers');
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual([]);
  });

  test('returns empty array when workers root does not exist', () => {
    const results = discoverWorkersServices('/non/existent/path', tmpDir);
    expect(results).toEqual([]);
  });

  test('discovers multiple services', () => {
    const openApiPkg = JSON.stringify({
      scripts: { 'openapi:codegen': 'cmd' },
    });
    const nonOpenApiPkg = JSON.stringify({
      scripts: { build: 'tsc' },
    });
    writeTmp('workers/api/package.json', openApiPkg);
    writeTmp('workers/auth/package.json', openApiPkg);
    writeTmp('workers/static/package.json', nonOpenApiPkg);
    const workersRoot = path.join(tmpDir, 'workers');
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toHaveLength(2);
    expect(results).toContain('workers/api');
    expect(results).toContain('workers/auth');
  });

  test('ignores files that are not directories', () => {
    writeTmp('workers/README.md', '# README');
    const workersRoot = path.join(tmpDir, 'workers');
    const results = discoverWorkersServices(workersRoot, tmpDir);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// discoverGoServices
// ---------------------------------------------------------------------------

describe('discoverGoServices', () => {
  test('finds Go service with openapi-codegen target', () => {
    const makefile = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    writeTmp('server/api/Makefile', makefile);
    const backendRoot = path.join(tmpDir, 'server');
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual(['server/api']);
  });

  test('ignores Go service without openapi-codegen target', () => {
    const makefile = `.PHONY: build\nbuild:\n\tgo build ./...\n`;
    writeTmp('server/worker/Makefile', makefile);
    const backendRoot = path.join(tmpDir, 'server');
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual([]);
  });

  test('returns empty array when backend root does not exist', () => {
    const results = discoverGoServices('/non/existent/path', tmpDir);
    expect(results).toEqual([]);
  });

  test('discovers multiple Go services', () => {
    const withTarget = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    const withoutTarget = `.PHONY: build\nbuild:\n\tgo build\n`;
    writeTmp('server/api/Makefile', withTarget);
    writeTmp('server/worker/Makefile', withTarget);
    writeTmp('server/utils/Makefile', withoutTarget);
    const backendRoot = path.join(tmpDir, 'server');
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toHaveLength(2);
    expect(results).toContain('server/api');
    expect(results).toContain('server/worker');
  });

  test('discovers nested Go service (backend/group/service/Makefile)', () => {
    // Simulates a group-level directory with no Makefile that contains a sub-service
    const withTarget = `.PHONY: openapi-codegen\nopenapi-codegen:\n\toapi-codegen ...\n`;
    writeTmp('server/group/service/Makefile', withTarget);
    // group/ itself has no Makefile — should look one level deeper
    const backendRoot = path.join(tmpDir, 'server');
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toContain('server/group/service');
  });

  test('ignores backend directory entries that are not directories', () => {
    writeTmp('server/README.md', '# Backend');
    const backendRoot = path.join(tmpDir, 'server');
    const results = discoverGoServices(backendRoot, tmpDir);
    expect(results).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// loadComponentPaths
// ---------------------------------------------------------------------------

describe('loadComponentPaths', () => {
  test('returns set of paths for ALL components (api-bearing and bare)', () => {
    const openapiDir = path.join(tmpDir, 'packages', 'openapi');
    const configPath = writeConfig(openapiDir);
    const paths = loadComponentPaths(configPath, openapiDir);
    // backend-api + workers-api (api-bearing) + frontend (bare/calls-only) = 3.
    // Bare entries are intentionally included so multi-instance same-type
    // components (e.g. a second worker that shares the api surface but has no
    // api: block of its own) are still recognized as registered — the
    // manifest-check discovery treats them as codegen targets too.
    expect(paths.size).toBe(3);
    expect(paths.has('server/api')).toBe(true);
    expect(paths.has('edge/workers/api')).toBe(true);
    expect(paths.has('frontend')).toBe(true);
  });

  test('returns paths for bare same-surface components (multi-instance case)', () => {
    // Mirrors the scaffolder's multi-worker / multi-go output: the FIRST
    // component of each type owns the api: block (surface owner); the SECOND
    // is a bare entry that still runs its OWN per-component codegen. The
    // manifest check must recognize the bare entry as covered, not flag it
    // as missing.
    const openapiDir = path.join(tmpDir, 'packages', 'openapi');
    const configPath = writeConfig(
      openapiDir,
      `
components:
  - name: worker-api
    path: edge/workers/api
    api:
      openapi: edge.yaml
      prefix: /edge/api
  - name: worker-edge
    path: edge/workers/edge
`.trim(),
    );
    const paths = loadComponentPaths(configPath, openapiDir);
    expect(paths.has('edge/workers/api')).toBe(true);
    expect(paths.has('edge/workers/edge')).toBe(true);
  });

  test('throws when config file does not exist', () => {
    expect(() => loadComponentPaths('/non/existent/config.yaml')).toThrow(/not found/);
  });

  test('throws when config has no components array', () => {
    const configPath = writeTmp('packages/openapi/config.yaml', 'foo: bar\n');
    expect(() => loadComponentPaths(configPath)).toThrow(/components/);
  });

  test("returns the single bare component's path", () => {
    const openapiDir = path.join(tmpDir, 'packages', 'openapi');
    fs.mkdirSync(openapiDir, { recursive: true });
    const configPath = path.join(openapiDir, 'config.yaml');
    fs.writeFileSync(
      configPath,
      `components:\n  - name: standalone\n    path: some/path\n`,
      'utf8',
    );
    const paths = loadComponentPaths(configPath, openapiDir);
    expect(paths.size).toBe(1);
    expect(paths.has('some/path')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// checkCoverage
// ---------------------------------------------------------------------------

describe('checkCoverage', () => {
  test('returns no missing when all discovered paths are in config', () => {
    const discovered = ['server/api', 'edge/workers/api'];
    const componentPaths = new Set(['server/api', 'edge/workers/api']);
    const result = checkCoverage(discovered, componentPaths);
    expect(result.missing).toEqual([]);
    expect(result.covered).toEqual(['server/api', 'edge/workers/api']);
    expect(result.discovered).toEqual(discovered);
  });

  test('returns missing paths not in config', () => {
    const discovered = ['server/api', 'server/worker'];
    const componentPaths = new Set(['server/api']);
    const result = checkCoverage(discovered, componentPaths);
    expect(result.missing).toEqual(['server/worker']);
    expect(result.covered).toEqual(['server/api']);
  });

  test('returns all as missing when config has no api-bearing components', () => {
    const discovered = ['server/api'];
    const result = checkCoverage(discovered, new Set());
    expect(result.missing).toEqual(['server/api']);
    expect(result.covered).toEqual([]);
  });

  test('returns empty results when no services discovered', () => {
    const result = checkCoverage([], new Set(['server/api']));
    expect(result.missing).toEqual([]);
    expect(result.covered).toEqual([]);
    expect(result.discovered).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// isGoServicePath / isWorkerServicePath
// ---------------------------------------------------------------------------

describe('service path definitions', () => {
  test('a Go service is at server/<name> or server/<group>/<name>', () => {
    for (const p of ['server/api', 'server/group/api', './server/api/', 'server\\api']) {
      expect(isGoServicePath(p), p).toBe(true);
    }
    for (const p of ['server', 'server/a/b/c', 'frontend', 'edge/workers/api', 'server//api']) {
      expect(isGoServicePath(p), p).toBe(false);
    }
  });

  test('a Worker is at edge/workers/<name>', () => {
    expect(isWorkerServicePath('edge/workers/api')).toBe(true);
    for (const p of ['edge/workers', 'edge/workers/a/b', 'edge/api', 'frontend']) {
      expect(isWorkerServicePath(p), p).toBe(false);
    }
  });
});
