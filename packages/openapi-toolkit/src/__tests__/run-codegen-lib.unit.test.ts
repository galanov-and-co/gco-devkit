import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  type Consumer,
  detectLanguage,
  resolveComponent,
  selectSelfCodegenComponents,
  validateComponentCompliance,
} from '../run-codegen-lib.js';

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

  function select(): { names: string[]; errors: string[] } {
    const selection = selectSelfCodegenComponents(components, tmpDir);
    return { names: selection.components.map((c) => c.name), errors: selection.errors };
  }

  test('regenerates a later Go service and a later Worker from their shared spec', () => {
    writeScaffold();
    expect(select()).toEqual({
      names: ['go-server', 'go-billing', 'worker-api', 'worker-jobs'],
      errors: [],
    });
  });

  test('leaves out a frontend and a mobile app without an error', () => {
    writeScaffold();
    writeTmp('mobile/app/package.json', JSON.stringify({ scripts: { start: 'expo start' } }));
    const selection = selectSelfCodegenComponents(
      [...components, { name: 'mobile-app', path: 'mobile/app', calls: ['go-server'] }],
      tmpDir,
    );
    expect(selection.components.map((c) => c.name)).not.toContain('frontend-web');
    expect(selection.components.map((c) => c.name)).not.toContain('mobile-app');
    expect(selection.errors).toEqual([]);
  });

  test('fails a bare entry whose directory is missing, naming it', () => {
    writeScaffold();
    fs.rmSync(path.join(tmpDir, 'edge/workers/jobs'), { recursive: true });
    expect(select().errors).toEqual([
      'Component "worker-jobs" (edge/workers/jobs): directory not found',
    ]);
  });

  test('fails a Go entry whose Makefile lacks openapi-codegen, naming it', () => {
    writeScaffold();
    writeTmp('server/billing/Makefile', 'build:\n\t@true\n');
    expect(select().errors).toEqual([
      'Component "go-billing" (server/billing): Makefile is missing target "openapi-codegen"',
    ]);
  });

  test('fails a Worker entry whose package.json lacks openapi:codegen, naming it', () => {
    writeScaffold();
    writeTmp(
      'edge/workers/jobs/package.json',
      JSON.stringify({ scripts: { dev: 'wrangler dev' } }),
    );
    expect(select().errors).toEqual([
      'Component "worker-jobs" (edge/workers/jobs): package.json is missing script "openapi:codegen"',
    ]);
  });

  test('leaves out a frontend whose directory holds wrangler.toml, without an error', () => {
    writeScaffold();
    // `mode:static` / `mode:ssr` write a frontend's own wrangler.toml.
    writeTmp('frontend/web/wrangler.toml', 'name = "web"\n');
    expect(select()).toEqual({
      names: ['go-server', 'go-billing', 'worker-api', 'worker-jobs'],
      errors: [],
    });
  });

  test("selects nothing and raises nothing for gco-iam's tree: a bare frontend at frontend/ with wrangler.toml", () => {
    writeTmp('frontend/wrangler.toml', 'name = "iam"\n');
    writeTmp('frontend/package.json', JSON.stringify({ scripts: { build: 'astro build' } }));
    expect(selectSelfCodegenComponents([{ name: 'frontend', path: 'frontend' }], tmpDir)).toEqual({
      components: [],
      errors: [],
    });
  });

  test('leaves out a bare entry outside server/<name> and edge/workers/<name>, whatever its files', () => {
    writeTmp('tools/gen/Makefile', 'build:\n\t@true\n');
    writeTmp('mobile/app/wrangler.toml', 'name = "x"\n');
    const entries = [
      { name: 'tools-gen', path: 'tools/gen' },
      { name: 'mobile-app', path: 'mobile/app' },
      { name: 'too-deep', path: 'server/a/b/c' },
    ];
    expect(selectSelfCodegenComponents(entries, tmpDir)).toEqual({ components: [], errors: [] });
  });

  test('selects a nested Go service at server/<group>/<name>, and fails it loudly without its target', () => {
    const nested = [{ name: 'go-payments', path: 'server/billing/payments' }];
    writeTmp('server/billing/payments/Makefile', goMakefile);
    expect(selectSelfCodegenComponents(nested, tmpDir)).toEqual({ components: nested, errors: [] });

    writeTmp('server/billing/payments/Makefile', 'build:\n\t@true\n');
    expect(selectSelfCodegenComponents(nested, tmpDir)).toEqual({
      components: [],
      errors: [
        'Component "go-payments" (server/billing/payments): Makefile is missing target "openapi-codegen"',
      ],
    });
  });

  test('fails a Go entry with no Makefile, naming it', () => {
    writeScaffold();
    fs.rmSync(path.join(tmpDir, 'server/billing/Makefile'));
    expect(select().errors).toEqual([
      'Component "go-billing" (server/billing): Makefile not found',
    ]);
  });

  test('keeps a component with an api block even before its directory exists', () => {
    const selection = selectSelfCodegenComponents(
      components.filter((c) => c.api !== undefined),
      tmpDir,
    );
    expect(selection).toEqual({
      components: components.filter((c) => c.api !== undefined),
      errors: [],
    });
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
