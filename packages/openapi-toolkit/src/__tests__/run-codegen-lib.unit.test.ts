import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  type Consumer,
  detectLanguage,
  loadComponents,
  resolveComponent,
  selectSelfCodegenComponents,
  validateComponentCompliance,
} from '../run-codegen-lib.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Minimal valid config.yaml with two api-bearing components and one calls-only
 * component (frontend). The spec files referenced by api.openapi are created
 * in the temp directory under packages/openapi/ by each test that needs them.
 */
function makeConfigYaml(openapiDir: string): string {
  // Write stub spec files so parseConfig validation passes
  fs.mkdirSync(openapiDir, { recursive: true });
  fs.writeFileSync(path.join(openapiDir, 'server.yaml'), "openapi: '3.0.0'\n");
  fs.writeFileSync(path.join(openapiDir, 'edge.yaml'), "openapi: '3.0.0'\n");

  return `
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
}

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-codegen-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function writeTmp(relPath: string, content: string): string {
  const p = path.join(tmpDir, relPath);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

function writeConfig(): { configPath: string; openapiDir: string } {
  const openapiDir = path.join(tmpDir, 'packages', 'openapi');
  const configPath = path.join(openapiDir, 'config.yaml');
  fs.mkdirSync(openapiDir, { recursive: true });
  fs.writeFileSync(configPath, makeConfigYaml(openapiDir), 'utf8');
  return { configPath, openapiDir };
}

// ---------------------------------------------------------------------------
// loadComponents
// ---------------------------------------------------------------------------

describe('loadComponents', () => {
  test('returns only components that have an api block', () => {
    const { configPath, openapiDir } = writeConfig();
    const components = loadComponents(configPath, openapiDir);
    // frontend has no api block — must be excluded
    expect(components).toHaveLength(2);
    const names = components.map((c) => c.name);
    expect(names).toContain('backend-api');
    expect(names).toContain('workers-api');
    expect(names).not.toContain('frontend');
  });

  test('returned components have path and api fields', () => {
    const { configPath, openapiDir } = writeConfig();
    const [first] = loadComponents(configPath, openapiDir);
    expect(first?.path).toBe('server/api');
    expect(first?.api).toBeDefined();
  });

  test('throws when config file does not exist', () => {
    expect(() => loadComponents('/non/existent/config.yaml')).toThrow(/not found/);
  });

  test('throws when config has no components array', () => {
    const p = writeTmp('packages/openapi/config.yaml', 'foo: bar\n');
    expect(() => loadComponents(p)).toThrow(/components/);
  });

  test('throws when config is empty', () => {
    const p = writeTmp('packages/openapi/config.yaml', '');
    // js-yaml v5 throws on an empty document; parseConfig wraps it as a parse failure.
    expect(() => loadComponents(p)).toThrow(/Failed to parse config\.yaml/);
  });

  test('returns empty array when all components have no api block', () => {
    const openapiDir = path.join(tmpDir, 'packages', 'openapi');
    fs.mkdirSync(openapiDir, { recursive: true });
    // frontend-only config — no api blocks anywhere; but we need at least one
    // component for the parser to accept the file. Use a minimal valid component
    // without an api block to test the filter logic indirectly via a single
    // calls-only component. Since parseConfig requires at least one component,
    // and calls entries must reference api-bearing components, we create a
    // stand-alone component with no api and no calls.
    const configPath = path.join(openapiDir, 'config.yaml');
    fs.writeFileSync(
      configPath,
      `components:\n  - name: standalone\n    path: some/path\n`,
      'utf8',
    );
    const components = loadComponents(configPath, openapiDir);
    expect(components).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// selectSelfCodegenComponents
// ---------------------------------------------------------------------------

describe('selectSelfCodegenComponents', () => {
  // The scaffold's shape: the first Go service and the first Worker own the shared specs; a later one of each is
  // a bare entry with its own codegen target generating from that spec; a frontend only calls.
  const components = [
    {
      name: 'go-server',
      path: 'server/server',
      api: { openapi: 'server.yaml', prefix: '/server' },
    },
    { name: 'go-billing', path: 'server/billing' },
    {
      name: 'worker-api',
      path: 'edge/workers/api',
      api: { openapi: 'edge.yaml', prefix: '/edge/api' },
    },
    { name: 'worker-jobs', path: 'edge/workers/jobs' },
    { name: 'frontend-web', path: 'frontend/web', calls: ['go-server', 'worker-api'] },
  ];
  const goMakefile = 'openapi-codegen: ## Run OpenAPI code generation\n\t@true\n';
  const workerPackage = JSON.stringify({
    scripts: { 'openapi:codegen': 'node scripts/orval-codegen.mjs' },
  });

  function writeScaffold(): void {
    for (const dir of ['server/server', 'server/billing']) writeTmp(`${dir}/Makefile`, goMakefile);
    for (const dir of ['edge/workers/api', 'edge/workers/jobs'])
      writeTmp(`${dir}/package.json`, workerPackage);
    writeTmp('frontend/web/package.json', JSON.stringify({ scripts: { build: 'astro build' } }));
  }

  test('regenerates a later Go service and a later Worker from their shared spec', () => {
    writeScaffold();
    expect(selectSelfCodegenComponents(components, tmpDir).map((c) => c.name)).toEqual([
      'go-server',
      'go-billing',
      'worker-api',
      'worker-jobs',
    ]);
  });

  test('leaves out a bare component without a codegen target, or with no directory', () => {
    writeScaffold();
    writeTmp('server/billing/Makefile', 'build:\n\t@true\n');
    fs.rmSync(path.join(tmpDir, 'edge/workers/jobs'), { recursive: true });
    expect(selectSelfCodegenComponents(components, tmpDir).map((c) => c.name)).toEqual([
      'go-server',
      'worker-api',
    ]);
  });

  test('keeps a component with an api block even before its directory exists', () => {
    expect(selectSelfCodegenComponents(components, tmpDir).map((c) => c.name)).toEqual([
      'go-server',
      'worker-api',
    ]);
  });
});

// ---------------------------------------------------------------------------
// detectLanguage
// ---------------------------------------------------------------------------

describe('detectLanguage', () => {
  test('returns go when only Makefile is present', () => {
    const serviceDir = path.join(tmpDir, 'server/api');
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(path.join(serviceDir, 'Makefile'), 'build:\n\tgo build\n');
    expect(detectLanguage(serviceDir)).toBe('go');
  });

  test('returns ts when only package.json is present', () => {
    const serviceDir = path.join(tmpDir, 'workers/api');
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(
      path.join(serviceDir, 'package.json'),
      JSON.stringify({ name: 'workers-api' }),
    );
    expect(detectLanguage(serviceDir)).toBe('ts');
  });

  test('throws when both Makefile and package.json are present', () => {
    const serviceDir = path.join(tmpDir, 'ambiguous');
    fs.mkdirSync(serviceDir, { recursive: true });
    fs.writeFileSync(path.join(serviceDir, 'Makefile'), 'build:\n\tgo build\n');
    fs.writeFileSync(path.join(serviceDir, 'package.json'), JSON.stringify({ name: 'x' }));
    expect(() => detectLanguage(serviceDir)).toThrow(/ambiguous/);
    expect(() => detectLanguage(serviceDir)).toThrow(/language/);
  });

  test('throws when neither Makefile nor package.json is present', () => {
    const serviceDir = path.join(tmpDir, 'empty-service');
    fs.mkdirSync(serviceDir, { recursive: true });
    expect(() => detectLanguage(serviceDir)).toThrow(/cannot detect language/);
  });
});

// ---------------------------------------------------------------------------
// resolveComponent
// ---------------------------------------------------------------------------

describe('resolveComponent', () => {
  function makeGoDir(relPath: string): void {
    const abs = path.join(tmpDir, relPath);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, 'Makefile'), 'build:\n\tgo build\n');
  }

  function makeTsDir(relPath: string): void {
    const abs = path.join(tmpDir, relPath);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, 'package.json'), JSON.stringify({ name: 'svc', scripts: {} }));
  }

  test('resolves Go component with language defaults', () => {
    makeGoDir('server/api');
    const component = {
      name: 'backend-api',
      path: 'server/api',
      api: { openapi: 'server.yaml', prefix: '/api' },
    };
    const resolved = resolveComponent(component, tmpDir);
    expect(resolved.language).toBe('go');
    expect(resolved.runner).toBe('make');
    expect(resolved.target).toBe('openapi-codegen');
    expect(resolved.check).toBe('openapi-codegen-check');
    expect(resolved.path).toBe('server/api');
  });

  test('resolves TS component with language defaults', () => {
    makeTsDir('edge/workers/api');
    const component = {
      name: 'workers-api',
      path: 'edge/workers/api',
      api: { openapi: 'edge.yaml', prefix: '/edge' },
    };
    const resolved = resolveComponent(component, tmpDir);
    expect(resolved.language).toBe('ts');
    expect(resolved.runner).toBe('pnpm');
    expect(resolved.target).toBe('openapi:codegen');
    expect(resolved.check).toBe('openapi:codegen:check');
  });

  test('throws when directory has neither Makefile nor package.json', () => {
    const abs = path.join(tmpDir, 'empty-svc');
    fs.mkdirSync(abs, { recursive: true });
    const component = {
      name: 'empty',
      path: 'empty-svc',
    };
    expect(() => resolveComponent(component, tmpDir)).toThrow(/cannot detect language/);
  });

  test('path is used as display identifier (no id field in result)', () => {
    makeTsDir('edge/workers/api');
    const component = {
      name: 'workers-api',
      path: 'edge/workers/api',
      api: { openapi: 'edge.yaml', prefix: '/edge' },
    };
    const resolved = resolveComponent(component, tmpDir);
    expect(resolved).not.toHaveProperty('id');
    expect(resolved.path).toBe('edge/workers/api');
  });
});

// ---------------------------------------------------------------------------
// validateComponentCompliance
// ---------------------------------------------------------------------------

describe('validateComponentCompliance', () => {
  function makeGoConsumer(relPath: string, makefileContent: string): Consumer {
    const abs = path.join(tmpDir, relPath);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, 'Makefile'), makefileContent);
    return {
      path: relPath,
      language: 'go',
      runner: 'make',
      target: 'openapi-codegen',
      check: 'openapi-codegen-check',
    };
  }

  function makeTsConsumer(relPath: string, scripts: Record<string, string>): Consumer {
    const abs = path.join(tmpDir, relPath);
    fs.mkdirSync(abs, { recursive: true });
    fs.writeFileSync(path.join(abs, 'package.json'), JSON.stringify({ name: 'svc', scripts }));
    return {
      path: relPath,
      language: 'ts',
      runner: 'pnpm',
      target: 'openapi:codegen',
      check: 'openapi:codegen:check',
    };
  }

  test('returns empty array when all components are compliant', () => {
    const goMakefile =
      '.PHONY: openapi-codegen openapi-codegen-check\nopenapi-codegen:\n\t...\nopenapi-codegen-check:\n\t...\n';
    const tsScripts = {
      'openapi:codegen': 'node scripts/codegen.mjs',
      'openapi:codegen:check': 'node scripts/codegen.mjs --check',
    };
    const consumers = [
      makeGoConsumer('server/api', goMakefile),
      makeTsConsumer('edge/workers/api', tsScripts),
    ];
    expect(validateComponentCompliance(consumers, tmpDir)).toEqual([]);
  });

  test('returns error when Go Makefile is missing the codegen target', () => {
    const makefile = '.PHONY: openapi-codegen-check\nopenapi-codegen-check:\n\t...\n';
    const consumer = makeGoConsumer('server/api', makefile);
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/server\/api/);
    expect(errors[0]).toMatch(/openapi-codegen/);
    expect(errors[0]).toMatch(/missing target/);
  });

  test('returns error when Go Makefile is missing the check target', () => {
    const makefile = '.PHONY: openapi-codegen\nopenapi-codegen:\n\t...\n';
    const consumer = makeGoConsumer('server/api', makefile);
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/openapi-codegen-check/);
  });

  test('returns error when Go Makefile does not exist', () => {
    const abs = path.join(tmpDir, 'server/no-makefile');
    fs.mkdirSync(abs, { recursive: true });
    const consumer: Consumer = {
      path: 'server/no-makefile',
      language: 'go',
      runner: 'make',
      target: 'openapi-codegen',
      check: 'openapi-codegen-check',
    };
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/Makefile not found/);
  });

  test('returns error when TS package.json is missing the codegen script', () => {
    const consumer = makeTsConsumer('workers/api', {
      'openapi:codegen:check': 'node scripts/codegen.mjs --check',
    });
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/workers\/api/);
    expect(errors[0]).toMatch(/openapi:codegen/);
    expect(errors[0]).toMatch(/missing script/);
  });

  test('returns error when TS package.json is missing the check script', () => {
    const consumer = makeTsConsumer('edge/workers/api', {
      'openapi:codegen': 'node scripts/codegen.mjs',
    });
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/openapi:codegen:check/);
  });

  test('returns error when TS package.json does not exist', () => {
    const abs = path.join(tmpDir, 'workers/no-pkg');
    fs.mkdirSync(abs, { recursive: true });
    const consumer: Consumer = {
      path: 'workers/no-pkg',
      language: 'ts',
      runner: 'pnpm',
      target: 'openapi:codegen',
      check: 'openapi:codegen:check',
    };
    const errors = validateComponentCompliance([consumer], tmpDir);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/package\.json not found/);
  });

  test('accumulates multiple errors across components', () => {
    const brokenMakefile = 'build:\n\tgo build\n'; // no openapi targets
    const brokenScripts = { build: 'tsc' }; // no openapi scripts
    const consumers = [
      makeGoConsumer('server/api', brokenMakefile),
      makeTsConsumer('edge/workers/api', brokenScripts),
    ];
    const errors = validateComponentCompliance(consumers, tmpDir);
    expect(errors.length).toBeGreaterThanOrEqual(3); // 2 Go + 1 TS minimum
  });

  test('skips structural validation for non-go/ts languages', () => {
    const abs = path.join(tmpDir, 'custom/svc');
    fs.mkdirSync(abs, { recursive: true });
    const consumer: Consumer = {
      path: 'custom/svc',
      language: 'rust',
      runner: 'cargo',
      target: 'openapi-codegen',
      check: 'openapi-codegen-check',
    };
    // Should not error — no structural check for unknown language
    expect(validateComponentCompliance([consumer], tmpDir)).toEqual([]);
  });
});
