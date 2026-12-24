/**
 * Integration tests for createProject().
 *
 * Each test calls createProject() with install: false and git: false, then
 * asserts the expected project structure and config file contents.
 */

import {
  mkdir,
  mkdtemp,
  rm,
  readFile,
  readdir,
  stat,
  lstat,
  readlink,
  writeFile,
} from 'node:fs/promises';
import { getFileInfo } from 'prettier';
import { parse as parseYaml, parseDocument } from 'yaml';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { createProject, templateFirstServiceSegments } from './create.js';
import { addComponent, addDatabase } from './add.js';
import {
  DEPENDENCY_OVERRIDES,
  type DependencyOverride,
  overridesFor,
} from './dependencies/sources.js';
import { expoNotifierRule, expoBearingCatalogs } from '../../gco-doctor/src/rules/expo-notifier.js';
import { distConsumingScripts } from '../acceptance/harness/dist-consumers.js';
import { checkCiMapping } from '../acceptance/harness/ci-mapping.js';
import { findDanglingComposeBuildRefs } from '../acceptance/harness/structural.js';
// The workspace toolkit's selector, the code the scaffold's root `openapi:codegen` runs.
import { selectSelfCodegenComponents } from '../../../packages/openapi-toolkit/src/run-codegen-lib.js';

// Isolation: createProject seeds the wiki when a checkout is reachable, and the
// GCO_WIKI_PATH fallback would point at the developer's REAL corpus. Unset it for
// the whole file so these scaffolds never pollute the authoritative wiki.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});

/**
 * The parsed `on`, `permissions` and `jobs` of the scaffolded `issue-reference.yml` — the
 * same three keys every live portfolio caller carries.
 */
const EXPECTED_ISSUE_REFERENCE_CALLER = {
  on: {
    pull_request: {
      types: ['opened', 'edited', 'reopened', 'synchronize', 'labeled', 'unlabeled'],
    },
  },
  permissions: { contents: 'read', 'pull-requests': 'read' },
  jobs: {
    'issue-reference': {
      uses: 'galanov-and-co/gco-devkit/.github/workflows/gco-issue-reference.yml@v1',
    },
  },
};

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function dirExists(dirPath: string): Promise<boolean> {
  try {
    const s = await stat(dirPath);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, 'utf-8');
  return JSON.parse(content);
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8');
}

function makeTargetDir(): string {
  return path.join(
    tmpdir(),
    `cga-create-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

// Track all temp dirs created so afterEach can clean them up even if assigned mid-test
/**
 * The bound of a test that runs a full create, or more than one create or add. Such a test takes 4 to 8 s on an idle
 * machine and ran past the 60 s default on a loaded fleet runner (gco-devkit#1773, gco-devkit#1916).
 */
const FULL_CREATE_TIMEOUT_MS = 180_000;

const tempDirs: string[] = [];

/** The `overrides:` heading and the three lines each of these entries renders as. */
function renderedOverridesBlock(overrides: readonly DependencyOverride[]): string[] {
  return [
    'overrides:',
    ...overrides.flatMap((o) => [
      `  # ${o.reason}`,
      `  # RETIRE: ${o.expiry}`,
      `  '${o.selector}': ${o.floor}`,
    ]),
  ];
}

/** The floors under a workspace file's `overrides:`, which follow its `catalog:` entries, as `entries` lines. */
function overridesBlock(content: string, entries: number): string[] {
  const lines = content.split('\n');
  const start = lines.indexOf('overrides:');
  if (start === -1) return [];
  const lastCatalogEntry = lines.indexOf("  '@galanov-and-co/i18n-cli>@galanov-and-co/i18n': 'catalog:'");
  const floors = Math.max(start, lastCatalogEntry) + 1;
  return ['overrides:', ...lines.slice(floors, floors + entries * 3)];
}

/** The `catalog:` overrides every project carries: one i18n and one of each FormatJS data package (gco-devkit#1829). */
const CATALOG_OVERRIDES = {
  '@formatjs/intl-datetimeformat': 'catalog:',
  '@formatjs/intl-listformat': 'catalog:',
  '@formatjs/intl-numberformat': 'catalog:',
  '@formatjs/intl-pluralrules': 'catalog:',
  '@formatjs/intl-relativetimeformat': 'catalog:',
  '@galanov-and-co/i18n-cli>@galanov-and-co/i18n': 'catalog:',
};

/** ESLint's three minimatch floors: every component and every database. */
const ESLINT_FLOORS = {
  'eslint@10>minimatch': '^11.0.10',
  '@eslint/config-array@0.23>minimatch': '^11.0.10',
  '@typescript-eslint/typescript-estree>minimatch': '^11.0.10',
};

/**
 * A website also floors css-what and css-select under astro's svgo 4, and domutils under stylelint's htmlparser2 9.
 */
const WEBSITE_FLOORS = {
  ...ESLINT_FLOORS,
  'svgo@4>css-what': '^8.1.0',
  'svgo@4>css-select': '^7.0.0',
  'htmlparser2@9>domutils': '^4.1.2',
};

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

// ─── 1. Full create test (all component types) ───────────────────────────────

describe('createProject — full create (all component types)', () => {
  it(
    'creates the target directory, package.json, and .gco.spec.json',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'my-product',
        org: 'test-org',
        domain: 'my-product.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'], go: ['svc'] },
        databases: { d1: ['db'] },
        install: false,
        git: false,
      });

      expect(await dirExists(targetDir)).toBe(true);

      const pkg = (await readJson(path.join(targetDir, 'package.json'))) as Record<string, unknown>;
      expect(pkg['name']).toBe('my-product');
      expect(pkg['version']).toBe('0.0.1');
      expect(pkg['private']).toBe(true);
      expect(pkg['gco-scaffold']).toBeUndefined();

      const spec = (await readJson(path.join(targetDir, '.gco.spec.json'))) as Record<
        string,
        unknown
      >;
      // `name` is the project identity — the project name (== dir name in real use).
      expect(spec['name']).toBe('my-product');
      expect(spec['org']).toBe('test-org');
      expect(spec['domain']).toBe('my-product.dev');
      expect(Array.isArray(spec['components'])).toBe(true);

      // Wiki-native: no local docs corpus is scaffolded.
      expect(await dirExists(path.join(targetDir, 'docs'))).toBe(false);
      // The file's first full create also pays its cold template and module loading, so it gets the full-create
      // budget its siblings have; at the default 60 s it times out on a loaded fleet runner (gco-devkit#1773).
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('registers gco-wiki-mcp and the ../gco-wiki writable roots across assistant configs', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const mcp = (await readJson(path.join(targetDir, '.mcp.json'))) as {
      mcpServers: Record<string, { args?: string[] }>;
    };
    expect(mcp.mcpServers['gco-wiki-mcp']).toBeDefined();
    expect(mcp.mcpServers['gco-mcp']).toBeUndefined();
    // The entry must LAUNCH the wiki MCP package, not merely exist under the
    // right key: a correctly-named server whose `args` point elsewhere starts
    // nothing, and every "is it defined?" assertion above stays green.
    expect(mcp.mcpServers['gco-wiki-mcp']?.args).toContain('@galanov-and-co/gco-wiki-mcp');

    const aiMcp = (await readJson(path.join(targetDir, '.ai', 'mcp', 'mcp.json'))) as {
      mcpServers: Record<string, unknown>;
    };
    expect(aiMcp.mcpServers['gco-wiki-mcp']).toBeDefined();

    const settings = (await readJson(path.join(targetDir, '.claude', 'settings.json'))) as {
      enabledMcpjsonServers: string[];
      permissions?: { additionalDirectories?: string[] };
    };
    expect(settings.enabledMcpjsonServers).toContain('gco-wiki-mcp');
    expect(settings.enabledMcpjsonServers).not.toContain('gco-mcp');
    expect(settings.permissions?.additionalDirectories).toContain('../gco-wiki');

    const codex = await readText(path.join(targetDir, '.codex', 'config.toml'));
    expect(codex).toContain('[mcp_servers.gco-wiki-mcp]');
    expect(codex).not.toContain('gco-mcp]');
    expect(codex).toContain('writable_roots = ["../gco-wiki"]');
    // workspace-write mode is required for the writable_roots grant to be honored.
    expect(codex).toContain('sandbox_mode = "workspace-write"');
  });

  it('creates root config files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const rootFiles = [
      '.npmrc',
      '.gitignore',
      'commitlint.config.js',
      'lefthook.yml',
      'pnpm-workspace.yaml',
      'compose.yaml',
      'renovate.json',
      'AGENTS.md',
      'CLAUDE.md',
    ];

    for (const f of rootFiles) {
      expect(await fileExists(path.join(targetDir, f)), `missing: ${f}`).toBe(true);
    }

    const renovateConfig = (await readJson(path.join(targetDir, 'renovate.json'))) as Record<
      string,
      unknown
    >;
    expect(renovateConfig['extends']).toEqual([
      'local>galanov-and-co/gco-devkit//configs/renovate/default',
    ]);
  });

  it('creates CLAUDE.md as a symlink to AGENTS.md and omits GEMINI.md', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const claudePath = path.join(targetDir, 'CLAUDE.md');
    const claudeStats = await lstat(claudePath);

    expect(claudeStats.isSymbolicLink()).toBe(true);
    expect(await readlink(claudePath)).toBe('AGENTS.md');
    expect(await fileExists(path.join(targetDir, 'GEMINI.md'))).toBe(false);
  });

  it('creates .github/workflows/ with root workflow files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    expect(await dirExists(workflowsDir)).toBe(true);

    // check-overrides.yml is a non-parameterized workflow that must exist
    expect(await fileExists(path.join(workflowsDir, 'check-overrides.yml'))).toBe(true);
    expect(await fileExists(path.join(workflowsDir, 'renovate.yml'))).toBe(true);

    const renovateWorkflow = await readText(path.join(workflowsDir, 'renovate.yml'));
    expect(renovateWorkflow).toContain('RENOVATE_REPOSITORIES');
    expect(renovateWorkflow).toContain('${{ github.repository }}');
    expect(renovateWorkflow).toContain("if: github.event_name == 'workflow_dispatch'");
    expect(renovateWorkflow).toContain('RENOVATE_FORCE={"schedule": null}');
    expect(renovateWorkflow).toContain('RENOVATE_REPORT_TYPE: logging');
    // Registry read for first-party packages (gco-devkit#1042): without both host rules
    // Renovate finds no versions of `@galanov-and-co/*` or the vrt-runner image. Parsed and
    // compared whole, so a rule that is malformed JSON or missing a field fails here.
    const renovateSteps = (
      parseYaml(renovateWorkflow) as {
        jobs: {
          renovate: { steps: { name?: string; run?: string; env?: Record<string, string> }[] };
        };
      }
    ).jobs.renovate.steps;
    const runRenovate = renovateSteps.find((step) => step.name === 'Run Renovate');
    expect(runRenovate, 'Run Renovate step').toBeDefined();
    const hostRules = runRenovate?.env?.['RENOVATE_HOST_RULES'];
    expect(hostRules, 'RENOVATE_HOST_RULES').toBeTypeOf('string');
    expect(JSON.parse(hostRules ?? '')).toEqual([
      {
        matchHost: 'npm.pkg.github.com',
        hostType: 'npm',
        username: 'x-access-token',
        token: '${{ secrets.GH__CI__PACKAGES_R_TOKEN }}',
      },
      {
        matchHost: 'ghcr.io',
        hostType: 'docker',
        username: 'x-access-token',
        password: '${{ secrets.GH__CI__PACKAGES_R_TOKEN }}',
      },
    ]);
    // An empty GH__CI__PACKAGES_R_TOKEN sends those lookups out anonymously, ending in the same
    // silent `no-result`; a step before Run Renovate names the secret in a warning.
    const credentialCheck = renovateSteps.findIndex(
      (step) =>
        step.env?.['GH__CI__PACKAGES_R_TOKEN'] === '${{ secrets.GH__CI__PACKAGES_R_TOKEN }}' &&
        step.run?.includes('if [ -z "$GH__CI__PACKAGES_R_TOKEN" ]') === true &&
        step.run.includes('::warning') &&
        step.run.includes('GH__CI__PACKAGES_R_TOKEN is empty'),
    );
    expect(credentialCheck, 'empty-GH__CI__PACKAGES_R_TOKEN warning step').toBeGreaterThanOrEqual(
      0,
    );
    expect(credentialCheck, 'warning step precedes Run Renovate').toBeLessThan(
      renovateSteps.indexOf(runRenovate!),
    );
    // An `if:` would let the check skip itself on exactly the run it exists for.
    expect(
      Object.hasOwn(renovateSteps[credentialCheck] ?? {}, 'if'),
      'warning step carries no if:',
    ).toBe(false);
    // The Renovate version (gco-devkit#1051): the validate-renovate-config action validates
    // configs with the Renovate image pinned in its validate.sh (gco-devkit#1236), so the
    // scaffold must run that same version, exactly: a major-only value runs releases younger
    // than the 7-day gate. Read from the `IMAGE=` assignment only, so the
    // file's comments cannot stand in for the pin; a bump there fails this test until the
    // template follows.
    const validateScript = await readText(
      fileURLToPath(
        new URL('../../../.github/actions/validate-renovate-config/validate.sh', import.meta.url),
      ),
    );
    const validatedVersions = [
      ...validateScript.matchAll(
        /^IMAGE='ghcr\.io\/renovatebot\/renovate:(\d+\.\d+\.\d+)@sha256:[a-f0-9]{64}'$/gm,
      ),
    ].map((m) => m[1]);
    expect(
      validatedVersions,
      "exactly one pinned IMAGE= in validate-renovate-config's validate.sh",
    ).toHaveLength(1);
    expect(
      (runRenovate as { with?: Record<string, unknown> } | undefined)?.with?.['renovate-version'],
      'Run Renovate renovate-version',
    ).toBe(validatedVersions[0]);

    // The `Issue Reference` caller (gco-devkit#272). Every key that decides the reported
    // context or whether the check re-runs, compared whole: the job id is half the
    // `issue-reference / Issue Reference` context, and a `types:` list missing `edited` or
    // `labeled` never re-runs the check after its remedy is applied.
    const issueReference = parseYaml(
      await readText(path.join(workflowsDir, 'issue-reference.yml')),
    ) as Record<string, unknown>;
    expect({
      on: issueReference['on'],
      permissions: issueReference['permissions'],
      jobs: issueReference['jobs'],
    }).toEqual(EXPECTED_ISSUE_REFERENCE_CALLER);

    // With no component, `updateReleasePlease` never runs, so this is the `create`
    // literal alone. Release-please applies the label as it opens each release pull
    // request; without it every one of them fails the caller above.
    const releasePlease = (await readJson(
      path.join(targetDir, '.github', 'release-please-config.json'),
    )) as Record<string, unknown>;
    expect(releasePlease['extra-label']).toBe('bot');
  });

  it('creates type-qualified component workflow files', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {
        website: ['main'],
        worker: ['api'],
        go: ['svc'],
      },
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    const expected = [
      'website-main-ci.yml',
      'website-main-deploy-staging.yml',
      'website-main-deploy-production.yml',
      'website-main-generate-vrt-baselines.yml',
      'website-main-psi.yml',
      'worker-api-ci.yml',
      'worker-deploy.yml',
      'go-svc-ci.yml',
      'go-deploy.yml',
      'openapi-ci.yml',
      'e2e-ci.yml',
    ];

    for (const fileName of expected) {
      expect(await fileExists(path.join(workflowsDir, fileName)), `missing: ${fileName}`).toBe(
        true,
      );
    }

    // The other half of `shouldRenderCommonWorkflow`'s mobile arm. This scenario
    // has no mobile component, so the adoptable-SDK notifier's caller must be
    // ABSENT — and so must the `catalogs.expo` block it reads, which is asserted
    // directly in the `expo-notifier` describe below. Absence of the caller alone
    // was never enough: the catalog used to ship here anyway, and gco-doctor's
    // `expo-notifier` rule reads the PAIR, so this assertion passed while the
    // scaffold failed a required check. A positive-only assertion elsewhere
    // cannot see an arm that returns `true` unconditionally.
    expect(
      await fileExists(path.join(workflowsDir, 'expo-adoptable.yml')),
      'expo-adoptable.yml rendered into a project with no mobile component',
    ).toBe(false);
  });

  it('always creates the e2e/ directory at the project root', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'e2e'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'e2e', 'package.json'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'e2e', 'playwright.config.ts'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts'))).toBe(true);
    const smoke = await readFile(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts'), 'utf8');
    expect(smoke).toContain(
      "test.skip('no HTTP components selected for smoke coverage', () => undefined);",
    );
  });

  it('creates website/main/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'website', 'main'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'website', 'main', 'package.json'))).toBe(true);
  });

  it('creates edge/workers/api/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'edge', 'workers', 'api'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'edge', 'workers', 'api', 'package.json'))).toBe(
      true,
    );
  });

  it('creates server/svc/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'server', 'svc'))).toBe(true);
    expect(await fileExists(path.join(targetDir, 'server', 'svc', 'Dockerfile'))).toBe(true);
  });

  it('creates edge/d1/db/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'edge', 'd1', 'db'))).toBe(true);
  });

  it('creates a d1 CI workflow per d1 database', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: { d1: ['main', 'audit'] },
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');

    // One thin-caller per d1 database.
    expect(
      await fileExists(path.join(workflowsDir, 'd1-main-ci.yml')),
      'missing: d1-main-ci.yml',
    ).toBe(true);
    expect(
      await fileExists(path.join(workflowsDir, 'd1-audit-ci.yml')),
      'missing: d1-audit-ci.yml',
    ).toBe(true);

    const mainWf = await readText(path.join(workflowsDir, 'd1-main-ci.yml'));
    expect(mainWf).toContain('galanov-and-co/gco-devkit/.github/workflows/gco-d1-ci.yml@v1');
    expect(mainWf).toContain('database-path: edge/d1/main');
    expect(mainWf).toContain('database-name: main');

    const auditWf = await readText(path.join(workflowsDir, 'd1-audit-ci.yml'));
    expect(auditWf).toContain('database-path: edge/d1/audit');
    expect(auditWf).toContain('database-name: audit');
  });

  it('does not create a d1 CI workflow when no d1 database exists', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });

    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    expect(await fileExists(path.join(workflowsDir, 'd1-main-ci.yml'))).toBe(false);
  });

  it('runs every path-filtered caller that judges the catalogs on a change to i18n/ or .gco.spec.json', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'], go: ['svc'], mobile: ['app'] },
      databases: { d1: ['main'] },
      install: false,
      git: false,
    });

    // Per caller with a `paths:` filter: whether each filtered event names both paths. A caller
    // without a filter runs on every change and is not listed.
    const workflowsDir = path.join(targetDir, '.github', 'workflows');
    const carried: Record<string, boolean | 'partly'> = {};
    for (const fileName of (await readdir(workflowsDir)).sort()) {
      const { on } = parseYaml(await readText(path.join(workflowsDir, fileName))) as {
        on?: Record<string, { paths?: string[] } | null>;
      };
      const filters = (['push', 'pull_request'] as const).flatMap(
        (event) => on?.[event]?.paths ?? [],
      );
      const events = (['push', 'pull_request'] as const).filter(
        (event) => on?.[event]?.paths !== undefined,
      );
      if (events.length === 0) continue;
      const named = ['i18n/**', '.gco.spec.json'].map((p) => filters.filter((f) => f === p).length);
      carried[fileName] = named.every((n) => n === events.length)
        ? true
        : named.every((n) => n === 0)
          ? false
          : 'partly';
    }

    expect(carried).toEqual({
      // The migrations under edge/d1/main: no job reads a catalog.
      'd1-main-ci.yml': false,
      // The pseudo-locale sweep reads `.gco.spec.json` and `i18n/resolved-sets.json`, and the stack serves the catalogs.
      'e2e-ci.yml': true,
      'website-main-ci.yml': true,
      // A Go service has no locale surface.
      'go-svc-ci.yml': false,
      'mobile-app-ci.yml': true,
      // The OpenAPI contract and the code generated from it.
      'openapi-ci.yml': false,
      // Renovate's own config and workflows: no job reads a catalog.
      'renovate-config.yml': false,
      // The lockfile and the released packages' release-deps.txt: no job reads a catalog.
      'release-deps.yml': false,
      'worker-api-ci.yml': true,
    });
  });

  it('pnpm-workspace.yaml contains all component paths', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], worker: ['api'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('website/main');
    expect(content).toContain('edge/workers/api');
    expect(content).toContain('edge/d1/db');
    expect(content).toContain('e2e');
    expect(content).not.toContain('server/');
  });

  it('.npmrc contains the devkit package registry line', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, '.npmrc'));
    expect(content).toContain('@galanov-and-co:registry=https://npm.pkg.github.com');
  });

  it('release-please-config.json has correct structure', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const config = (await readJson(
      path.join(targetDir, '.github', 'release-please-config.json'),
    )) as Record<string, unknown>;

    // After addComponent(), website/main should be in packages
    const packages = config['packages'] as Record<string, unknown>;
    expect(packages['website/main']).toBeDefined();
    expect(config['tag-separator']).toBe('-');
    expect(config['include-component-in-tag']).toBe(true);
    // The literal, carried through `updateReleasePlease` for the website.
    expect(config['extra-label']).toBe('bot');
  });

  it('release-please-config.json releases a chore(deps) bump, and no commit to tests alone', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'], go: ['svc'] },
      databases: {},
      install: false,
      git: false,
    });

    const config = (await readJson(path.join(targetDir, '.github', 'release-please-config.json'))) as {
      packages: Record<string, { 'exclude-paths'?: string[] }>;
      'changelog-sections': { type: string; hidden?: boolean }[];
    };
    // release-please's rule: a visible type, and a file of the component outside its excluded folders.
    const releases = (type: string, file: string): boolean =>
      config['changelog-sections'].some((section) => section.type === type && section.hidden !== true) &&
      Object.entries(config.packages).some(
        ([component, entry]) =>
          file.startsWith(`${component}/`) &&
          !(entry['exclude-paths'] ?? []).some((folder) => file.startsWith(`${folder}/`)),
      );

    // The shared Renovate preset types every Go module and base image bump `chore(deps):`, security fixes included, so
    // a hidden `chore` would keep them from production.
    expect(releases('chore', 'server/svc/go.mod')).toBe(true);
    expect(releases('chore', 'website/main/Dockerfile')).toBe(true);
    expect(releases('fix', 'website/main/tests/unit/seo.unit.test.ts')).toBe(false);
  });

  it('release-please-manifest.json contains component version', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    // The updater writes to .release-please-manifest.json (dot-prefixed)
    const manifestPath = path.join(targetDir, '.release-please-manifest.json');
    expect(await fileExists(manifestPath)).toBe(true);

    const manifest = (await readJson(manifestPath)) as Record<string, unknown>;
    expect(manifest['website/main']).toBe('0.0.0');
  });
});

// ─── 1b. Website ported parity files ────────────────────────────────────────

describe('createProject — website ported parity files', () => {
  it('builds before the page-weight step in quality:local', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'fe-quality',
      org: 'test-org',
      domain: 'fe-quality.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const pkg = (await readJson(path.join(targetDir, 'website', 'main', 'package.json'))) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['performance:page-weight']).toBe(
      'tsx scripts/performance/assert-page-weight-budgets.ts',
    );
    // ORDER, not the exact tail, and the set of dist readers is DERIVED rather
    // than listed. It was a hand-kept array of two, and the third dist reader
    // (the string-coverage sweep) was added to `quality:local` without it —
    // exactly the failure a hand-kept list has in every phase of that plan.
    // A step is a dist reader when the module it runs names `dist` in a path
    // literal; the rule and its scope live in `harness/dist-consumers.ts`.
    const steps = pkg.scripts['quality:local']?.split(' && ') ?? [];
    const build = steps.indexOf('pnpm build');
    expect(build).toBeGreaterThanOrEqual(0);

    const feRoot = path.join(targetDir, 'website', 'main');
    // Script name → the step string it came from, so a step written
    // `pnpm run x` is located again by what the chain actually says.
    const stepOf = new Map<string, string>();
    for (const step of steps) {
      const name = /^pnpm (?:run )?(\S+)$/.exec(step)?.[1];
      if (name !== undefined && !stepOf.has(name)) stepOf.set(name, step);
    }
    // Every script is examined, not just the chain's: the chain now holds one module-run step, so its own
    // scripts can no longer show the rule discriminating.
    const scan = await distConsumingScripts(
      pkg.scripts,
      Object.keys(pkg.scripts),
      async (modulePath) => {
        const absolute = path.join(feRoot, modulePath);
        return (await fileExists(absolute)) ? readText(absolute) : undefined;
      },
    );

    // Denominators. `examined` proves the rule was pointed at a real tree and
    // read modules; the inequality proves it DISCRIMINATES — a rule that
    // reported every script would satisfy "consumers is non-empty" while saying
    // nothing, and one that reported none would make the loop below vacuous.
    expect(
      scan.consumers.length,
      `no dist reader recognised among ${scan.examined.join(', ')}`,
    ).toBeGreaterThan(0);
    expect(
      scan.examined.length,
      `every examined script was called a dist reader: ${scan.examined.join(', ')}`,
    ).toBeGreaterThan(scan.consumers.length);
    // A FLOOR, not the membership: this one reads `dist/` today, so a rule
    // that silently stopped matching must fail here rather than pass over an
    // empty set. A second dist reader needs no edit to this line — that is what
    // separates a floor from the hand-kept list this replaced.
    for (const known of ['performance:page-weight']) {
      expect(
        scan.consumers,
        `the derivation stopped recognising \`${known}\` as a dist reader`,
      ).toContain(known);
    }

    const chained = scan.consumers.filter((name) => stepOf.has(name));
    expect(chained, 'quality:local runs no dist reader the rule can see').toContain(
      'performance:page-weight',
    );
    for (const distConsumer of chained) {
      expect(
        steps.indexOf(stepOf.get(distConsumer)!),
        `${distConsumer} reads dist/ and must run after the build`,
      ).toBeGreaterThan(build);
    }
    // Dist readers the quality:local chain does not name: the build's own asserts and the Worker bundle run
    // inside `build`, after `astro build`, and `test:build` runs a vitest config whose tests read the output.
    expect(pkg.scripts['build']).toMatch(
      /astro build && tsx scripts\/i18n\/assert-build\.ts && pnpm worker:bundle$/,
    );
    expect(
      steps.indexOf('pnpm test:build'),
      'test:build reads dist/ and must run after the build',
    ).toBeGreaterThan(build);
  });

  it('ports SEO, OG, test setup, and config files into the website component', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'fe-parity',
      org: 'test-org',
      domain: 'fe-parity.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const feRoot = path.join(targetDir, 'website', 'main');

    // The rule is an error, not a warning: generated projects use
    // `eslint --max-warnings 0`, so this is the literal-copy gate they receive.
    const eslint = await readText(path.join(feRoot, 'eslint.config.js'));
    expect(eslint).toMatch(/'local\/no-hardcoded-user-string': 'error'/);

    // Finding #10 — SEO/OG sources
    const ogFiles = [
      'src/utils/seo.ts',
      'src/utils/og-image-options.ts',
      'src/og/endpoints/static.ts',
      'src/og/shared/og-config.ts',
      'src/og/shared/og-template.ts',
      'src/og/shared/assert-page-meta.ts',
      // Every page renders under `[locale]`, its OG metadata beside it. The OG
      // image is text-free, so it ships no fonts.
      'src/pages/[locale]/_index.meta.ts',
      'src/pages/[locale]/index.astro',
      'src/pages/og/[...route].png.ts',
      'src/config/templates/cloudflare.config.ts',
      'src/assets/brand/logo.svg',
    ];
    for (const f of ogFiles) {
      expect(await fileExists(path.join(feRoot, f)), `missing: ${f}`).toBe(true);
    }

    // Finding #11 — test setup
    expect(await fileExists(path.join(feRoot, 'tests/setup/browser-mocks.ts'))).toBe(true);
    expect(await fileExists(path.join(feRoot, 'tests/integration/__fixtures__/handlers.ts'))).toBe(
      true,
    );

    // Finding #23 — config dotfiles
    expect(await fileExists(path.join(feRoot, '.stylelintrc.json'))).toBe(true);
    expect(await fileExists(path.join(feRoot, '.lighthouserc.cjs'))).toBe(true);
    expect(await readText(path.join(feRoot, '.lighthouserc.cjs'))).toContain("upload: { target: 'filesystem'");
    expect(await fileExists(path.join(feRoot, '.axe.json'))).toBe(true);

    // Finding #35 — .env.example documentation
    const envExample = await readText(path.join(feRoot, '.env.example'));
    expect(envExample.split('\n').length).toBeGreaterThan(20);
    expect(envExample).toContain('STANDALONE_DEV');
    expect(envExample).toContain('HOST_API_PORT');
    expect(envExample).toContain('HOST_WORKERS_PORT');

    // Finding #36 — .gitignore present with the expected entries
    expect(await fileExists(path.join(feRoot, '.gitignore'))).toBe(true);
    const gitignore = await readText(path.join(feRoot, '.gitignore'));
    for (const entry of [
      'dist/',
      'node_modules/',
      '.astro/',
      '.a11y/',
      '.performance/',
      '.psi-reports/',
      '.seo',
      '.e2e',
      '.lighthouseci/',
      '.stylelintcache',
      '.integration-tests/',
      '.vrt/',
    ]) {
      expect(gitignore, `missing entry: ${entry}`).toContain(entry);
    }
  });

  it("keeps the build's Worker bundle out of the website's format:check", async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'fe-format',
      org: 'test-org',
      domain: 'fe-format.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const feRoot = path.join(targetDir, 'website', 'main');
    // Each mode's build writes inside the website: a static build's `worker:bundle` runs a wrangler dry run into
    // OUTDIR under `.wrangler/`, and an SSR build writes its Build Output, among the MODE_BUILD_ARTIFACTS. Git
    // ignores them through the root .gitignore, but `prettier --check .` run here reads only this directory's two
    // ignore files, so a local build followed by format:check fails unless one of them names each path.
    const bundler = await readText(path.join(feRoot, 'scripts', 'bundle-worker.ts'));
    const outdir = /const OUTDIR = '([^']+)';/.exec(bundler)?.[1];
    expect(outdir, 'bundle-worker.ts no longer declares OUTDIR').toBeDefined();
    const modeArtifacts = await readText(path.join(feRoot, 'scripts', 'mode-artifacts.ts'));
    const artifactList = /export const MODE_BUILD_ARTIFACTS = \[([^\]]*)\]/.exec(
      modeArtifacts,
    )?.[1];
    expect(artifactList, 'mode-artifacts.ts no longer declares MODE_BUILD_ARTIFACTS').toBeDefined();
    const artifacts = [...artifactList!.matchAll(/'([^']+)'/g)].map((match) => match[1]!);
    expect(artifacts, 'MODE_BUILD_ARTIFACTS read as empty').not.toHaveLength(0);
    const ignorePath = [path.join(feRoot, '.gitignore'), path.join(feRoot, '.prettierignore')];
    // The two files wrangler's dry run writes into OUTDIR (gco-devkit#907), and every SSR build artifact.
    const built = [
      ...['locale-router.js', 'README.md'].map((file) => `${outdir!}/${file}`),
      ...artifacts,
    ];
    for (const file of built) {
      const info = await getFileInfo(path.join(feRoot, file), { ignorePath });
      expect(info.ignored, `prettier checks ${file}`).toBe(true);
    }
    // Control: the bundled source itself is still checked, so the entry is no blanket ignore.
    const source = path.join(feRoot, 'src', 'locale-router.ts');
    expect(await fileExists(source)).toBe(true);
    expect((await getFileInfo(source, { ignorePath })).ignored).toBe(false);
  });
});

// ─── 2. Website-only create ──────────────────────────────────────────────────

describe('createProject — website-only', () => {
  it('renders the single smoke test without a trailing blank line', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'website-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const smoke = await readFile(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts'), 'utf8');
    expect(smoke).not.toMatch(/\n\n$/);
  });

  it('creates website directory but no edge/ or server/ directory', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'website-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'website', 'main'))).toBe(true);
    expect(await dirExists(path.join(targetDir, 'edge'))).toBe(false);
    expect(await dirExists(path.join(targetDir, 'server'))).toBe(false);
  });

  it('does not create go-deploy.yml workflow', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'website-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(await fileExists(path.join(targetDir, '.github', 'workflows', 'go-deploy.yml'))).toBe(
      false,
    );
  });

  it('does not create worker-deploy.yml workflow for website-only', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'website-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(
      await fileExists(path.join(targetDir, '.github', 'workflows', 'worker-deploy.yml')),
    ).toBe(false);
  });

  it('always creates e2e-ci.yml workflow', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'website-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(await fileExists(path.join(targetDir, '.github', 'workflows', 'e2e-ci.yml'))).toBe(true);
  });

  // Without a website nothing serves `/`: Traefik answers 404 there, and the reusable's
  // default probe fails a healthy stack. The probe asks what the smoke test checks.
  it.each([
    ['a Go service', { go: ['web'] }, '/server/health'],
    ['a Worker', { worker: ['api'] }, '/edge/api/health'],
    ['a Go service and a Worker', { go: ['web'], worker: ['api'] }, '/server/health'],
    ['a website', { website: ['main'], go: ['web'] }, undefined],
  ])(
    'e2e-ci.yml probes the stack-health path of a project with %s',
    async (_shape, components, expected) => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'health-probe',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components,
        databases: {},
        install: false,
        git: false,
      });

      const workflow = parseYaml(
        await readText(path.join(targetDir, '.github', 'workflows', 'e2e-ci.yml')),
      ) as { jobs: { e2e: { with: Record<string, string> } } };
      expect(workflow.jobs.e2e.with['stack-health-path']).toBe(expected);
      if (expected !== undefined) {
        expect(await readText(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts'))).toContain(
          `request.get('${expected}')`,
        );
      }
    },
  );
});

// ─── 3. Initial pnpm-workspace.yaml content ──────────────────────────────────

describe('createProject — initial pnpm-workspace.yaml', () => {
  it('exists and is valid YAML when no components are requested', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
    expect(await fileExists(workspacePath)).toBe(true);

    const content = await readText(workspacePath);
    // Must parse as valid YAML without throwing
    const parsed = parseYaml(content) as Record<string, unknown>;
    expect(parsed).toBeTruthy();
  });

  it('only contains root-owned e2e when no components are requested', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    // Assert the `packages:` LIST, not the whole file — the file also carries the
    // full catalog, whose entries can contain these substrings (e.g.
    // `@gluestack-ui/utils` → "utils"). With no components the workspace has only
    // the root-owned `e2e` package.
    const packages = (parseYaml(content) as { packages?: string[] }).packages ?? [];
    expect(packages).toEqual(['e2e']);
  });

  // gco-devkit#1172: every component type lints with ESLint 10, whose minimatch 10
  // carries GHSA-g3hv-75wg-m249, and a mobile app's @expo/fingerprint resolves it
  // too. A website also floors astro's svgo 4 css-what (GHSA-2xp8-p559-r942) and
  // css-select, and htmlparser2 9's domutils (GHSA-67qx-9g9r-35qr). A mobile app also
  // floors react-native-svg's css-select, and moves babel-plugin-istanbul 6's test-exclude 6, whose glob 7
  // carries GHSA-c6wh-w8c3-cv3g, to 7. The whole map is asserted, so a second, unplanned
  // override fails here as surely as a missing one.
  it.each<[string, Record<string, string[]>, Record<string, string>]>([
    ['a website', { website: ['main'] }, WEBSITE_FLOORS],
    ['a worker', { worker: ['api'] }, ESLINT_FLOORS],
    ['a go', { go: ['api'] }, ESLINT_FLOORS],
    [
      'a mobile',
      { mobile: ['app'] },
      {
        ...ESLINT_FLOORS,
        '@expo/fingerprint>minimatch': '^11.0.10',
        '@jest/reporters@30>glob': '^14.0.6',
        'jest-config@30>glob': '^14.0.6',
        'jest-runtime@30>glob': '^14.0.6',
        '@sentry/bundler-plugins@10>glob': '^14.0.6',
        'test-exclude@7>glob': '^14.0.6',
        'test-exclude@7>minimatch': '^11.0.10',
        'react-native-svg@15>css-select': '^7.0.0',
        'jsdom@26>parse5': '^8.1.1',
        '@types/jsdom@21>parse5': '^8.1.1',
        'babel-plugin-istanbul@6>test-exclude': '^7.0.2',
      },
    ],
  ])(
    'emits exactly the expected floor overrides for %s project',
    async (_label, components, expected) => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'ws-overrides',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components,
        databases: {},
        install: false,
        git: false,
      });

      const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
      const parsed = parseYaml(content) as { overrides?: Record<string, string> };
      expect(parsed.overrides).toEqual({ ...CATALOG_OVERRIDES, ...expected });
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  // A root-only project carries no ESLint, so `deps:overrides:check` would grade
  // the floors NOT USED there and the scaffold's weekly
  // `check-overrides.yml --apply` would strip them — after which a later `add`
  // brings the vulnerable parents back with no floor. The floors arrive with the
  // first component or database instead (the `add` rows below).
  it('emits no floor for a root-only project, only the catalog entries', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const parsed = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      overrides?: unknown;
    };
    expect(parsed.overrides).toEqual(CATALOG_OVERRIDES);
  });

  it('writes each override with its reason and RETIRE condition directly above it', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    const expected = overridesFor([{ type: 'website' }], []);
    expect(
      overridesBlock(await readText(path.join(targetDir, 'pnpm-workspace.yaml')), expected.length),
    ).toEqual(renderedOverridesBlock(expected));
    expect(expected).toHaveLength(6);
    expect(DEPENDENCY_OVERRIDES).toHaveLength(17);
  });

  it.each([
    ['worker', 'api'],
    ['website', 'main'],
  ] as const)(
    'add %s on a root-only project inserts the floor, reason and RETIRE comment included',
    async (type, name) => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'ws-overrides',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
      });

      await addComponent(type, name, { projectRoot: targetDir, skipInstall: true });

      const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
      const parsed = parseYaml(content) as { overrides?: Record<string, string> };
      expect(parsed.overrides).toEqual({
        ...CATALOG_OVERRIDES,
        ...(type === 'worker' ? ESLINT_FLOORS : WEBSITE_FLOORS),
      });
      const expected = overridesFor([{ type }], []);
      expect(overridesBlock(content, expected.length)).toEqual(renderedOverridesBlock(expected));
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  // gco-devkit#1172: a D1 and a Postgres database both lint with ESLint 10, so
  // each brings its minimatch floors the way a component does.
  it.each<[string, { d1?: string[]; postgres?: string[] }, Record<string, string> | undefined]>([
    ['a d1', { d1: ['main'] }, ESLINT_FLOORS],
    ['a postgres', { postgres: ['main'] }, ESLINT_FLOORS],
  ])(
    'create with %s database alone emits the expected overrides',
    async (_label, databases, expected) => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'ws-overrides',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases,
        install: false,
        git: false,
      });

      const parsed = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
        overrides?: Record<string, string>;
      };
      expect(parsed.overrides).toEqual({ ...CATALOG_OVERRIDES, ...expected });
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('addDatabase d1 on a root-only project inserts the floor, reason and RETIRE comment included', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    await addDatabase('d1', 'main', { projectRoot: targetDir });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    const parsed = parseYaml(content) as { overrides?: Record<string, string> };
    expect(parsed.overrides).toEqual({ ...CATALOG_OVERRIDES, ...ESLINT_FLOORS });
    const expected = overridesFor([], [{ type: 'd1' }]);
    expect(overridesBlock(content, expected.length)).toEqual(renderedOverridesBlock(expected));
  });

  // gco-devkit#1172: the Postgres package lints with ESLint 10, so its add brings
  // ESLint's minimatch floors.
  it('addDatabase postgres on a root-only project inserts the ESLint minimatch floors', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    await addDatabase('postgres', 'main', { projectRoot: targetDir, skipWorkflowRender: true });

    const content = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    const parsed = parseYaml(content) as { overrides?: Record<string, string> };
    const expected = overridesFor([], [{ type: 'postgres' }]);
    expect(parsed.overrides).toEqual({ ...CATALOG_OVERRIDES, ...ESLINT_FLOORS });
    expect(overridesBlock(content, expected.length)).toEqual(renderedOverridesBlock(expected));
  });

  // The shape is checked before the database is scaffolded, as it is for a
  // component: refusing only at the workspace step would leave `edge/d1/main/` on
  // disk with no manifest entry.
  it('addDatabase d1 refuses a non-mapping overrides before writing anything', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });
    const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
    const manifestPath = path.join(targetDir, '.gco.spec.json');
    const rendered = await readText(wsPath);
    await writeFile(wsPath, rendered.replace(/^overrides:\n(?: {2}.*\n)+/m, 'overrides: not-a-mapping\n'), 'utf-8');
    const wsBefore = await readText(wsPath);
    const manifestBefore = await readText(manifestPath);

    const error = await addDatabase('d1', 'main', { projectRoot: targetDir }).catch(
      (err: unknown) => err,
    );

    expect((error as Error).message).toBe(
      `${wsPath}: \`overrides\` is not a mapping, so the dependency floors cannot be added to it.`,
    );
    expect(await fileExists(path.join(targetDir, 'edge'))).toBe(false);
    expect(await readText(wsPath)).toBe(wsBefore);
    expect(await readText(manifestPath)).toBe(manifestBefore);
  });

  // A Postgres add reads and writes `overrides` as a D1 add does (gco-devkit#1172):
  // `absent` stands in for a project scaffolded before the floors reached it (or
  // one whose owner deleted them), and gets every floor its shape calls for;
  // `not-a-mapping` is refused before anything is written.
  it.each<[string, { worker?: string[] }, { d1?: string[] }]>([
    ['1+ components', { worker: ['api'] }, {}],
    ['an existing d1', {}, { d1: ['main'] }],
  ])(
    'addDatabase postgres beside %s amends or refuses overrides',
    async (_label, components, databases) => {
      for (const state of ['absent', 'not-a-mapping'] as const) {
        const targetDir = makeTargetDir();
        tempDirs.push(targetDir);
        await createProject({
          projectName: 'ws-overrides',
          org: 'test-org',
          domain: 'test.dev',
          targetDir,
          components,
          databases,
          install: false,
          git: false,
        });
        const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
        const doc = parseDocument(await readText(wsPath));
        if (state === 'absent') doc.delete('overrides');
        else doc.set('overrides', 'not-a-mapping');
        await writeFile(wsPath, doc.toString(), 'utf-8');

        const result = await addDatabase('postgres', 'pg', {
          projectRoot: targetDir,
          skipWorkflowRender: true,
        }).catch((err: unknown) => err);

        const parsed = parseYaml(await readText(wsPath)) as { overrides?: unknown };
        if (state === 'absent') {
          expect(result).not.toBeInstanceOf(Error);
          expect(parsed.overrides).toEqual(ESLINT_FLOORS);
        } else {
          expect((result as Error).message).toBe(
            `${wsPath}: \`overrides\` is not a mapping, so the dependency floors cannot be added to it.`,
          );
          expect(parsed.overrides).toBe('not-a-mapping');
        }
      }
    },
    360_000,
  );

  // A D1 add brings the floors whatever else the project holds: the D1 alone
  // lints with ESLint 10.
  it(
    'addDatabase d1 on a project with components whose overrides is absent inserts the floors',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'ws-overrides',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { worker: ['api'] },
        databases: {},
        install: false,
        git: false,
      });
      const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
      const doc = parseDocument(await readText(wsPath));
      doc.delete('overrides');
      await writeFile(wsPath, doc.toString(), 'utf-8');

      await addDatabase('d1', 'main', { projectRoot: targetDir });

      const content = await readText(wsPath);
      const parsed = parseYaml(content) as { overrides?: Record<string, string> };
      expect(parsed.overrides).toEqual(ESLINT_FLOORS);
      const expected = overridesFor([{ type: 'worker' }], [{ type: 'd1' }]);
      expect(overridesBlock(content, expected.length)).toEqual(renderedOverridesBlock(expected));
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  // The shape is checked before the component is scaffolded: refusing only at
  // the workspace step left `website/main/` on disk with no manifest entry, so
  // the retry then refused as "already exists on disk".
  it('add refuses a non-mapping overrides before writing anything', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'ws-overrides',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });
    const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
    const manifestPath = path.join(targetDir, '.gco.spec.json');
    const rendered = await readText(wsPath);
    await writeFile(wsPath, rendered.replace(/^overrides:\n(?: {2}.*\n)+/m, 'overrides: not-a-mapping\n'), 'utf-8');
    const wsBefore = await readText(wsPath);
    const manifestBefore = await readText(manifestPath);

    const error = await addComponent('website', 'main', {
      projectRoot: targetDir,
      skipInstall: true,
    }).catch((err: unknown) => err);

    expect((error as Error).message).toBe(
      `${wsPath}: \`overrides\` is not a mapping, so the dependency floors cannot be added to it.`,
    );
    expect(await fileExists(path.join(targetDir, 'website'))).toBe(false);
    expect(await readText(wsPath)).toBe(wsBefore);
    expect(await readText(manifestPath)).toBe(manifestBefore);
  });

  it(
    'add on a project that already carries the floor leaves pnpm-workspace.yaml byte-identical',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      // worker + go: `packages/openapi` is already listed and a go component is not
      // a pnpm package, so the second go touches nothing in this file but the
      // override pass under test.
      await createProject({
        projectName: 'ws-overrides',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { worker: ['api'], go: ['server'] },
        databases: {},
        install: false,
        git: false,
      });
      const wsPath = path.join(targetDir, 'pnpm-workspace.yaml');
      const before = await readText(wsPath);

      await addComponent('go', 'payments', { projectRoot: targetDir, skipInstall: true });

      expect(await readText(wsPath)).toBe(before);
    },
    FULL_CREATE_TIMEOUT_MS,
  );
});

describe('createProject — root codegen covers later Go services and Workers', () => {
  it(
    'selects later Go and Worker entries, not the website with its wrangler.toml nor the mobile app',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'later-codegen',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['web'], mobile: ['app'], go: ['server'], worker: ['api'] },
        databases: {},
        install: false,
        git: false,
      });
      await addComponent('go', 'billing', { projectRoot: targetDir, skipInstall: true });
      await addComponent('worker', 'jobs', { projectRoot: targetDir, skipInstall: true });
      // `pnpm mode:static` needs an install, which this tier does not run. Its step 5 writes the website's own
      // wrangler.toml from the scaffold's static template; do that step, the one that gives the website a wrangler file.
      const websiteDir = path.join(targetDir, 'website/web');
      const staticTemplate = path.join(
        websiteDir,
        'src/config/templates/wrangler.static.template.toml',
      );
      await writeFile(path.join(websiteDir, 'wrangler.toml'), await readText(staticTemplate));

      const config = parseYaml(
        await readText(path.join(targetDir, 'packages/openapi/config.yaml')),
      ) as {
        components: Parameters<typeof selectSelfCodegenComponents>[0];
      };
      expect(config.components.map((c) => c.name)).toEqual(
        expect.arrayContaining(['website-web', 'mobile-app']),
      );

      const selection = selectSelfCodegenComponents(config.components, targetDir);
      expect(selection.errors).toEqual([]);
      expect(selection.components.map((c) => c.name).sort()).toEqual([
        'go-billing',
        'go-server',
        'worker-api',
        'worker-jobs',
      ]);
    },
    FULL_CREATE_TIMEOUT_MS,
  );
});

// ─── 5. Duplicate component prevention ───────────────────────────────────────

describe('createProject — duplicate component prevention', () => {
  it('throws when two website entries have the same name', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'dupe-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main', 'main'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/Duplicate component name/);
  });

  it('throws when two worker entries have the same name', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'dupe-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { worker: ['api', 'api'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/Duplicate component name/);
  });

  it('refuses the same name across different types before writing anything', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'cross-type-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['main'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow('Duplicate component name "main" for types "website" and "worker".');
    expect(await fileExists(targetDir)).toBe(false);
  });
});

describe('createProject — websiteDomains', () => {
  it("refuses a domain another site's staging host holds, before writing anything", async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'domains-test',
        org: 'test-org',
        domain: 'example.com',
        targetDir,
        components: { website: ['main', 'status'] },
        databases: {},
        websiteDomains: { status: 'staging.example.com' },
        install: false,
        git: false,
      }),
    ).rejects.toThrow(
      'Cannot give website "status" the domain "staging.example.com" is the staging host of the project.',
    );
    expect(await fileExists(targetDir)).toBe(false);
  });
});

describe('createProject — localizedWorkers', () => {
  it('refuses a name that is not among the workers it creates, before writing anything', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'localized-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'] },
        databases: {},
        localizedWorkers: ['main'],
        install: false,
        git: false,
      }),
    ).rejects.toThrow(
      'localizedWorkers names "main", which is not among the workers this project creates.',
    );
    expect(await fileExists(targetDir)).toBe(false);
  });
});

describe('createProject — database names', () => {
  it.each([
    ['postgres', 'user', 'is a Postgres keyword'],
    ['postgres', 'public', 'cannot take a schema named "public"'],
    ['postgres', 'pg_main', 'Postgres reserves names starting with pg_'],
    ['postgres', 'a'.repeat(64), 'at most 63 characters'],
    ['d1', 'main-db', 'Database name "main-db" is invalid'],
  ] as const)('refuses %s database %j before writing anything', async (type, name, reason) => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'db-name-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: { [type]: [name] },
        install: false,
        git: false,
      }),
    ).rejects.toThrow(reason);
    expect(await fileExists(targetDir)).toBe(false);
  });
});

/** Every file under `dir`, by its path relative to `dir`. */
async function filesUnder(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name);
      files[path.relative(dir, full)] = await readText(full);
    }
  }
  return files;
}

describe('createProject — compat date', () => {
  it(
    'gives byte-identical worker files on two days a year apart',
    async () => {
      const workerFiles: Record<string, string>[] = [];
      for (const day of ['2026-11-28T12:00:00Z', '2027-11-28T12:00:00Z']) {
        const targetDir = makeTargetDir();
        tempDirs.push(targetDir);
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(day) });
        try {
          await createProject({
            projectName: 'dated',
            org: 'test-org',
            domain: 'dated.dev',
            targetDir,
            components: { worker: ['api'] },
            databases: { d1: ['main'] },
            install: false,
            git: false,
          });
        } finally {
          vi.useRealTimers();
        }
        workerFiles.push(await filesUnder(path.join(targetDir, 'edge/workers/api')));
      }

      expect(Object.keys(workerFiles[0]!)).toContain('wrangler.toml');
      expect(workerFiles[1]).toStrictEqual(workerFiles[0]);
    },
    FULL_CREATE_TIMEOUT_MS,
  );
});

describe("createProject — a new D1's journal table", () => {
  it('records __d1_migrations and sets it in every env of the package and the bound worker', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'journal',
      org: 'test-org',
      domain: 'journal.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: { d1: ['main'] },
      install: false,
      git: false,
    });

    const spec = JSON.parse(await readText(path.join(targetDir, '.gco.spec.json'))) as {
      databases: Record<string, unknown>[];
    };
    expect(spec.databases).toEqual([
      {
        type: 'd1',
        name: 'main',
        path: 'edge/d1/main',
        schemas: ['public'],
        migrationsTable: '__d1_migrations',
      },
    ]);
    const journalLines = (text: string): number =>
      (text.match(/^migrations_table = "__d1_migrations"$/gm) ?? []).length;
    expect(journalLines(await readText(path.join(targetDir, 'edge/d1/main/wrangler.toml')))).toBe(
      3,
    );
    expect(
      journalLines(await readText(path.join(targetDir, 'edge/workers/api/wrangler.toml'))),
    ).toBe(3);
  });
});

// ─── 6. Single compose.yaml ───────────────────────────────────────────────────

describe('createProject — single compose.yaml', () => {
  it('root-only: compose.yaml has traefik, no include: key', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'root-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    expect(parsed['include']).toBeUndefined();
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['traefik']).toBeDefined();
  });

  it(
    'never creates compose.server.yaml or compose.edge.yaml',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'full-stack',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'], go: ['svc'] },
        databases: { d1: ['db'] },
        install: false,
        git: false,
      });

      expect(await fileExists(path.join(targetDir, 'compose.server.yaml'))).toBe(false);
      expect(await fileExists(path.join(targetDir, 'compose.edge.yaml'))).toBe(false);
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('Go component: postgres and Go service appear in compose.yaml', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'go-proj',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['svc'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    // Stateless go (theme E): no postgres without an explicit/implicit binding.
    expect(services['postgres']).toBeUndefined();
    expect(services['go-svc']).toBeDefined();
    expect(parsed['include']).toBeUndefined();
  });

  it('go + postgres: per-DB postgres container, go service wired to it', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'go-pg-proj',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['svc'] },
      databases: { postgres: ['core'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    const volumes = parsed['volumes'] as Record<string, unknown>;
    expect(services['postgres-core']).toBeDefined();
    expect(services['postgres-migrate-core']).toBeDefined();
    expect(services['go-svc']).toBeDefined();
    expect(volumes['pgdata-core-dev']).toBeDefined();

    // The database URL reaches the service as the secret file PRIMARY_DB_URL
    // under SECRETS_DIR, never as an environment variable.
    const go = services['go-svc'] as Record<string, unknown>;
    expect(go['environment']).toEqual({ SECRETS_DIR: '/run/dev-secrets' });
    expect(go['configs']).toEqual([
      { source: 'go-svc-primary-db-url', target: '/run/dev-secrets/PRIMARY_DB_URL' },
    ]);
    const configs = parsed['configs'] as Record<string, { content: string }>;
    expect(configs['go-svc-primary-db-url']?.content).toContain('postgres-core:5432/core_dev');
    expect(content).not.toMatch(/DB_(PRIMARY|REPLICA)_URL/);

    // The dev probe is the image's process-only healthcheck command, the one
    // the hub runs, never a routed path under the request cap.
    expect((go['healthcheck'] as Record<string, unknown>)['test']).toEqual(['CMD', 'healthcheck']);
  });

  it(
    'Go services serve under /server: the first at /server, a later one at /server/<name>',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'server-prefix',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], go: ['web', 'billing'] },
        databases: {},
        install: false,
        git: false,
      });

      const parsed = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as {
        services: Record<string, { labels: string[] }>;
      };
      expect(parsed.services['go-web']?.labels).toContain(
        'traefik.http.routers.go-web.rule=PathRegexp(`^/server(/|$)`)',
      );
      expect(parsed.services['go-billing']?.labels).toContain(
        'traefik.http.routers.go-billing.rule=PathRegexp(`^/server/billing(/|$)`)',
      );
      expect(await readText(path.join(targetDir, 'server/web/cmd/main.go'))).toContain(
        'const apiPrefix = "/server"\n',
      );
      expect(await readText(path.join(targetDir, 'server/billing/cmd/main.go'))).toContain(
        'const apiPrefix = "/server/billing"\n',
      );
      const openapi = parseYaml(
        await readText(path.join(targetDir, 'packages/openapi/config.yaml')),
      ) as {
        components: { name: string; api?: { prefix: string } }[];
      };
      expect(openapi.components.find((c) => c.name === 'go-web')?.api?.prefix).toBe('/server');
      expect(await readText(path.join(targetDir, 'e2e/smoke.e2e.test.ts'))).toContain(
        "request.get('/server/health')",
      );
      expect(
        await readText(path.join(targetDir, 'website/main/src/config/dev-proxy.ts')),
      ).toContain("'^/server([/?]|$)': {");
      for (const file of [
        'compose.yaml',
        'packages/openapi/config.yaml',
        'e2e/smoke.e2e.test.ts',
      ]) {
        expect(await readText(path.join(targetDir, file)), file).not.toMatch(
          /\/api\/(web|billing)\b/,
        );
      }
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    "ranks a later Go service's router above the first's, and the first's above a website's",
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'server-rank',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], go: ['web', 'b'] },
        databases: {},
        install: false,
        git: false,
      });
      const { services } = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as {
        services: Record<string, { labels: string[] }>;
      };
      // Traefik's priority: the router's own `priority` label, or else the length of its rule.
      const priority = (key: string): number => {
        const labels = services[key]?.labels ?? [];
        const explicit = labels.find((l) => l.startsWith(`traefik.http.routers.${key}.priority=`));
        if (explicit !== undefined) return Number(explicit.split('=')[1]);
        const rule = labels.find((l) => l.startsWith(`traefik.http.routers.${key}.rule=`));
        return rule === undefined
          ? Number.NaN
          : rule.length - `traefik.http.routers.${key}.rule=`.length;
      };
      // The shortest later name, one letter, is the closest its rule comes to the first's length.
      expect(priority('go-b')).toBeGreaterThan(priority('go-web'));
      expect(priority('go-web')).toBeGreaterThan(priority('website-main'));
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it("routes the standalone dev proxy's /server and /edge keys only within their path segments", async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'server-proxy',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'], go: ['web'] },
      databases: {},
      install: false,
      git: false,
    });
    // Imported from a copy: the scaffolded website's tsconfig extends a package this checkout does not install.
    const copyDir = await mkdtemp(path.join(tmpdir(), 'dev-proxy-'));
    tempDirs.push(copyDir);
    const copy = path.join(copyDir, 'dev-proxy.ts');
    await writeFile(
      copy,
      await readText(path.join(targetDir, 'website/main/src/config/dev-proxy.ts')),
    );
    const { resolveDevProxy } = (await import(copy)) as {
      resolveDevProxy: () => Record<string, unknown>;
    };
    // Vite tries the keys in order against `req.url`: a key starting with `^` is a regular expression, any other
    // a plain string prefix.
    const keyFor = (url: string) =>
      Object.keys(resolveDevProxy()).find((k) =>
        k.startsWith('^') ? new RegExp(k).test(url) : url.startsWith(k),
      );
    for (const url of ['/server', '/server/', '/server/health', '/server?x=1']) {
      expect(keyFor(url), url).toBe('^/server([/?]|$)');
    }
    expect(keyFor('/edge/api/health'), '/edge/api/health').toBe('^/edge/');
    for (const url of [
      '/servers',
      '/serverless/x',
      '/server-status',
      '/edges',
      '/edge-admin/',
      '/edgewise',
    ]) {
      expect(keyFor(url), url).toBeUndefined();
    }
  });

  it.each([
    ['server', '/server'],
    ['edge', '/edge'],
  ])(
    'refuses a website named %s, the reserved %s prefix, before writing anything',
    async (name, prefix) => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await expect(
        createProject({
          projectName: 'reserved-name',
          org: 'test-org',
          domain: 'test.dev',
          targetDir,
          components: { website: [name], go: ['web'] },
          databases: {},
          install: false,
          git: false,
        }),
      ).rejects.toThrow(new RegExp(`"${name}" is reserved.*${prefix}`));
      expect(await fileExists(path.join(targetDir, 'compose.yaml'))).toBe(false);
    },
  );

  it('refuses a later Go service named after a route the first serves under /server', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'server-collision',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { go: ['web', 'health'] },
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/Go component "health" would serve at \/server\/health/);
    expect(await fileExists(path.join(targetDir, 'compose.yaml'))).toBe(false);
  });

  it("guards, at create time, exactly the first path segments of the server spec's template", async () => {
    const template = await readFile(
      fileURLToPath(new URL('../templates/root/packages/openapi/server.yaml.eta', import.meta.url)),
      'utf-8',
    );
    const paths = Object.keys((parseYaml(template) as { paths: Record<string, unknown> }).paths);
    const expected = [...new Set(paths.map((p) => p.split('/')[1]))];
    expect(expected.length).toBeGreaterThan(0);
    expect(await templateFirstServiceSegments('segments')).toEqual(expected);
  });

  it('refuses at create time by the segments derived from the server spec, not a fixed list', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    // The derived set reads the rendered spec through firstPathSegments; a fixed list would ignore this mock.
    vi.resetModules();
    vi.doMock('./engine/go-route-prefix.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('./engine/go-route-prefix.js')>()),
      firstPathSegments: () => ['billing'],
    }));
    try {
      const { createProject: create } = await import('./create.js');
      await expect(
        create({
          projectName: 'server-derived',
          org: 'test-org',
          domain: 'test.dev',
          targetDir,
          components: { go: ['web', 'billing'] },
          databases: {},
          install: false,
          git: false,
        }),
      ).rejects.toThrow(/Go component "billing" would serve at \/server\/billing/);
      // Refused before any file is written, not later by `add go` against the rendered spec.
      expect(await fileExists(path.join(targetDir, 'compose.yaml'))).toBe(false);
    } finally {
      vi.doUnmock('./engine/go-route-prefix.js');
      vi.resetModules();
    }
  });

  it(
    'single website: its Traefik router owns the root, below the /server and /edge routers',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'single-fe',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'] },
        databases: {},
        install: false,
        git: false,
      });

      const parsed = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as {
        services: Record<string, { labels: string[] }>;
      };
      expect(parsed.services['website-main']?.labels).toEqual(
        expect.arrayContaining([
          'traefik.http.routers.website-main.rule=Host(`localhost`) && PathPrefix(`/`)',
          'traefik.http.routers.website-main.priority=1',
        ]),
      );
      // The rule matches the website's Astro base.
      expect(await readText(path.join(targetDir, 'website/main/astro.config.ts'))).toContain(
        "base: '/'",
      );
      expect(parsed.services['worker-api']?.labels).toContain(
        'traefik.http.routers.worker-api.rule=PathRegexp(`^/edge/api(/|$)`)',
      );
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    'multi-website: each website has a Traefik host of its own and keeps its /<name> base',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'multi-fe',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main', 'admin'] },
        databases: {},
        install: false,
        git: false,
      });

      const parsed = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as {
        services: Record<string, { labels: string[] }>;
      };
      // `astro dev` loads `/@vite/client` and `/src/...` from the origin root whatever its base, so a path rule would
      // leave them unrouted: each website owns a host, every path on it. The first website was added as the sole
      // one, at the root of `localhost`; the second moved it to its host.
      for (const name of ['main', 'admin']) {
        expect(parsed.services[`website-${name}`]?.labels).toEqual(
          expect.arrayContaining([
            `traefik.http.routers.website-${name}.rule=Host(\`${name}.localhost\`)`,
            `traefik.http.routers.website-${name}.priority=1`,
          ]),
        );
        expect(await readText(path.join(targetDir, `website/${name}/astro.config.ts`))).toContain(
          `base: '/${name}'`,
        );
      }
      expect(await readText(path.join(targetDir, 'compose.yaml'))).not.toContain('PathPrefix');
      // The starter smoke test reaches the first website on its host, through the helper that knows the port.
      expect(await readText(path.join(targetDir, 'e2e', 'smoke.e2e.test.ts'))).toContain(
        "await page.goto(websiteURL(websiteNamed('main'), 'en/'));",
      );
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    'adding a second website leaves an edited router rule of the first alone',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'edited-fe',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'] },
        databases: {},
        install: false,
        git: false,
      });
      const composePath = path.join(targetDir, 'compose.yaml');
      const edited = 'traefik.http.routers.website-main.rule=Host(`app.localhost`)';
      await writeFile(
        composePath,
        (await readText(composePath)).replace(
          'traefik.http.routers.website-main.rule=Host(`localhost`) && PathPrefix(`/`)',
          edited,
        ),
        'utf-8',
      );

      const result = await addComponent('website', 'admin', {
        projectRoot: targetDir,
        skipInstall: true,
      });

      const content = await readText(composePath);
      expect(content).toContain(edited);
      expect(content).toContain('traefik.http.routers.website-admin.rule=Host(`admin.localhost`)');
      // The kept rule is named, as the rebase names the files it leaves to the owner.
      expect(result.staleAfterRebase).toContain('compose.yaml');
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    'adding a third website names no router rule, edited or not: only 1 → 2 moves one',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await createProject({
        projectName: 'third-fe',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main', 'admin'] },
        databases: {},
        install: false,
        git: false,
      });
      const composePath = path.join(targetDir, 'compose.yaml');
      const generated = 'traefik.http.routers.website-admin.rule=Host(`admin.localhost`)';
      const edited = 'traefik.http.routers.website-admin.rule=Host(`admin.example.test`)';
      const before = await readText(composePath);
      expect(before).toContain(generated);
      await writeFile(composePath, before.replace(generated, edited), 'utf-8');

      const result = await addComponent('website', 'ops', {
        projectRoot: targetDir,
        skipInstall: true,
      });

      const content = await readText(composePath);
      expect(content).toContain(edited);
      expect(content).toContain('traefik.http.routers.website-ops.rule=Host(`ops.localhost`)');
      expect(result.rebasedFiles).toEqual([]);
      expect(result.staleAfterRebase).toEqual([]);
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('multi-worker: each worker has a distinct path-segment router', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'multi-worker',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api', 'edge'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    expect(content).toContain('routers.worker-api.rule');
    expect(content).toContain('routers.worker-edge.rule');
    // Workers route under the `/edge` type-prefix, disambiguated by name.
    expect(content).toContain('PathRegexp(`^/edge/api(/|$)`)');
    expect(content).toContain('PathRegexp(`^/edge/edge(/|$)`)');
  });

  it('refuses a second Postgres database by name, before writing anything', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'multi-pg',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { go: ['svc'] },
        databases: { postgres: ['main', 'analytics'] },
        install: false,
        git: false,
      }),
    ).rejects.toThrow(
      '--postgres names "main" and "analytics": a project has one Postgres database, as a hub tenant has one ' +
        'database. Pass one --postgres, and once the project exists give each further module a schema in "main" ' +
        '(create-gco-app add schema main <schema>). A component that needs a Postgres database of its own ' +
        'belongs in a second app.',
    );
    expect(await fileExists(targetDir)).toBe(false);
  });

  it("names --type postgres in the refusal when a D1 shares the Postgres database's name", async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await expect(
      createProject({
        projectName: 'multi-pg',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: { d1: ['main'], postgres: ['main', 'analytics'] },
        install: false,
        git: false,
      }),
    ).rejects.toThrow('(create-gco-app add schema main <schema> --type postgres)');
    expect(await fileExists(targetDir)).toBe(false);
  });

  it('allows several D1 databases beside the Postgres one, and a D1 that shares its name', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'multi-d1-pg',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: { d1: ['main', 'audit'], postgres: ['main'] },
      install: false,
      git: false,
    });

    const spec = JSON.parse(await readText(path.join(targetDir, '.gco.spec.json'))) as {
      databases: { type: string; name: string }[];
    };
    expect(spec.databases.map((d) => `${d.type}/${d.name}`)).toEqual([
      'd1/main',
      'd1/audit',
      'postgres/main',
    ]);
  });

  it('two Go services share the one Postgres database', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'shared-pg',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['api', 'jobs'] },
      databases: { postgres: ['main'] },
      install: false,
      git: false,
    });

    // Both services bind the one database implicitly; neither is reported unbound.
    const spec = JSON.parse(await readText(path.join(targetDir, '.gco.spec.json'))) as {
      components: { name: string; databases?: string[] }[];
    };
    expect(spec.components.map((c) => [c.name, c.databases])).toEqual([
      ['api', ['main']],
      ['jobs', ['main']],
    ]);
    expect(result.unboundComponents).toEqual([]);

    // One container, one volume, one schemas job and one migration job, which both services wait on.
    const parsed = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as Record<
      string,
      unknown
    >;
    const services = parsed['services'] as Record<string, Record<string, unknown>>;
    expect(
      Object.keys(services)
        .filter((k) => /^(postgres|schemas)-/.test(k))
        .sort(),
    ).toEqual(['postgres-main', 'postgres-migrate-main', 'schemas-main']);
    expect(
      Object.keys(parsed['volumes'] as Record<string, unknown>).filter((k) =>
        k.startsWith('pgdata-'),
      ),
    ).toEqual(['pgdata-main-dev']);
    const configs = parsed['configs'] as Record<string, { content: string }>;
    for (const name of ['api', 'jobs']) {
      const go = services[`go-${name}`]!;
      expect(go['environment']).toEqual({ SECRETS_DIR: '/run/dev-secrets' });
      expect(go['configs']).toEqual([
        { source: `go-${name}-primary-db-url`, target: '/run/dev-secrets/PRIMARY_DB_URL' },
      ]);
      expect(go['depends_on']).toEqual({
        'migrate-ready': { condition: 'service_completed_successfully' },
      });
      expect(configs[`go-${name}-primary-db-url`]?.content).toBe(
        'postgres://app:dev_password@postgres-main:5432/main_dev?sslmode=disable',
      );

      // Each service's tests and queries run against the one database package.
      const dir = path.join(targetDir, 'server', name);
      expect(await readText(path.join(dir, 'Makefile'))).toContain(
        'DB_DIR := ../../server/postgres/main\n',
      );
      expect(await readText(path.join(dir, 'pkg', 'testutil', 'db.go'))).toContain(
        'const databasePackage = "../../server/postgres/main"',
      );
      expect(await readText(path.join(dir, 'sqlc.yaml'))).toContain(
        'schema: ../../server/postgres/main/main/schema.sql',
      );
      expect(await readText(path.join(dir, 'pkg', 'config', 'config.go'))).toContain(
        'PrimaryDBURL = "PRIMARY_DB_URL"',
      );
    }

    // The one host port, at the Postgres default.
    expect(await readText(path.join(targetDir, '.env.example'))).toContain(
      "# PostgreSQL direct access — the project's Postgres database\n# HOST_POSTGRES_MAIN_PORT=5432\n",
    );
  });

  it('a Postgres database: its first schema, its CI caller, and its migration image released', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'pg-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: { postgres: ['main'] },
      install: false,
      git: false,
    });

    const spec = (await readJson(path.join(targetDir, '.gco.spec.json'))) as {
      databases: { schemas: string[] }[];
    };
    expect(spec.databases[0]?.schemas).toEqual(['main']);
    expect(
      await fileExists(path.join(targetDir, 'server', 'postgres', 'main', 'main', 'schema.sql')),
    ).toBe(true);

    const config = (await readJson(
      path.join(targetDir, '.github', 'release-please-config.json'),
    )) as {
      packages: Record<string, unknown>;
    };
    expect(config.packages['server/postgres/main']).toEqual({
      'release-type': 'node',
      component: 'postgres-main',
    });

    const workflows = path.join(targetDir, '.github', 'workflows');
    expect(await readText(path.join(workflows, 'postgres-main-ci.yml'))).toContain(
      'gco-postgres-ci.yml@v1',
    );
    // No Go service, yet the migration image needs its platforms.
    expect(await readText(path.join(workflows, 'release.yml'))).toContain(
      'platforms: linux/amd64,linux/arm64',
    );
  });

  it('multi-d1 worker: ambiguous spec leaves worker unbound with notice', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'multi-d1',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: { d1: ['main', 'audit'] },
      install: false,
      git: false,
    });

    // The worker is ambiguously unbound (2 d1, no auto-pick).
    expect(result.unboundComponents).toHaveLength(1);
    expect(result.unboundComponents[0]?.component.name).toBe('api');
    expect(result.unboundComponents[0]?.dbType).toBe('d1');
    expect(result.unboundComponents[0]?.candidateDbNames).toEqual(['main', 'audit']);

    const readme = await readText(path.join(targetDir, 'README.md'));
    expect(readme).toContain('**worker/api** has no d1 binding');
    expect(readme).toContain('create-gco-app add binding api d1 <d1-name>');
  });

  it('unambiguous + stateless: no unbound notice, no README section', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    // Unambiguous: exactly one postgres → go auto-binds it (not unbound).
    const bound = await createProject({
      projectName: 'pg-bound',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['svc'] },
      databases: { postgres: ['main'] },
      install: false,
      git: false,
    });
    expect(bound.unboundComponents).toHaveLength(0);
    const boundReadme = await readText(path.join(targetDir, 'README.md'));
    expect(boundReadme).not.toContain('## Unbound Components');

    // Stateless: no postgres at all → go is intentionally stateless, not unbound.
    const statelessDir = makeTargetDir();
    tempDirs.push(statelessDir);
    const stateless = await createProject({
      projectName: 'go-stateless',
      org: 'test-org',
      domain: 'test.dev',
      targetDir: statelessDir,
      components: { go: ['svc'] },
      databases: {},
      install: false,
      git: false,
    });
    expect(stateless.unboundComponents).toHaveLength(0);
    const statelessReadme = await readText(path.join(statelessDir, 'README.md'));
    expect(statelessReadme).not.toContain('## Unbound Components');
  });

  it('worker + D1: both services appear in compose.yaml with depends_on', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'edge-proj',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;
    expect(services['worker-api']).toBeDefined();
    // D1 migrations are per-worker. No top-level `d1-migrate-<db>` and no
    // shared `migrate-ready` barrier: the only thing that reads a D1 is the
    // worker that binds it, and it owns its own state volume + chain.
    expect(services['d1-migrate-db']).toBeUndefined();
    expect(services['migrate-ready']).toBeUndefined();
    const workerService = services['worker-api'] as Record<string, unknown>;
    const dependsOn = workerService['depends_on'] as Record<string, unknown>;
    expect(dependsOn['worker-d1-ready-api']).toBeDefined();
    expect(workerService['volumes']).toEqual(['wrangler-state-api:/app/edge/.wrangler']);
    expect(services['worker-d1-migrate-api-db']).toBeDefined();
    expect(services['worker-d1-ready-api']).toBeDefined();
    // Compose `up --wait` needs a Worker readiness signal, not merely a
    // running Wrangler process. Probe the same unstripped route Hono serves;
    // Traefik only becomes relevant after this direct-container check is green.
    const healthcheck = workerService['healthcheck'] as Record<string, unknown>;
    expect(healthcheck['test']).toEqual([
      'CMD',
      'node',
      '-e',
      "fetch('http://127.0.0.1:8787/edge/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
    ]);
    expect(healthcheck['retries']).toBe(12);
    // The worker's own barrier is what gates it, and it gates on the worker's
    // own migration chain — the property the deleted shared barrier used to
    // assert, now stated where it is actually true.
    const workerReadyDependsOn = (services['worker-d1-ready-api'] as Record<string, unknown>)[
      'depends_on'
    ] as Record<string, unknown>;
    expect(workerReadyDependsOn['worker-d1-migrate-api-db']).toBeDefined();
    // …and that chain migrates the volume the worker actually mounts.
    const workerMigrate = services['worker-d1-migrate-api-db'] as Record<string, unknown>;
    expect(workerMigrate['volumes']).toEqual(['wrangler-state-api:/app/edge/.wrangler']);
    expect(parsed['include']).toBeUndefined();
  });

  it(
    'full create: all services in compose.yaml, no include:',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'full-stack',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'], go: ['svc'] },
        databases: { d1: ['db'] },
        install: false,
        git: false,
      });

      const content = await readText(path.join(targetDir, 'compose.yaml'));
      const parsed = parseYaml(content) as Record<string, unknown>;
      const services = parsed['services'] as Record<string, unknown>;
      expect(services['traefik']).toBeDefined();
      expect(services['website-main']).toBeDefined();
      expect(services['worker-api']).toBeDefined();
      expect(services['go-svc']).toBeDefined();
      // Stateless go: no postgres unless explicitly bound.
      expect(services['postgres']).toBeUndefined();
      expect(services['worker-d1-migrate-api-db']).toBeDefined();
      expect(services['d1-migrate-db']).toBeUndefined();
      expect(parsed['include']).toBeUndefined();
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('volumes declared in compose.yaml when workers and D1 exist', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'vol-test',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'], go: ['svc'] },
      databases: { d1: ['db'] },
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'compose.yaml'));
    const parsed = parseYaml(content) as Record<string, unknown>;
    const volumes = parsed['volumes'] as Record<string, unknown>;
    expect(volumes['wrangler-state-api']).toBeDefined();
    // The shared volume is gone, not merely unmounted: declaring it is what
    // let a second migration chain write state no container reads.
    expect(volumes['wrangler-state']).toBeUndefined();
    // Stateless go (no postgres binding): no pgdata volume.
    expect(volumes['pgdata-dev']).toBeUndefined();
  });
});

// ─── 6b. packages/openapi/ scaffold gate ─────────────────────────────────────

describe('createProject — packages/openapi/ scaffold gate', () => {
  const openapiFiles = ['config.yaml', 'server.yaml', 'edge.yaml', 'common.yaml'];

  it('worker-only: scaffolds packages/openapi/ with all yaml stubs + README', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'worker-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });

    const openapiDir = path.join(targetDir, 'packages', 'openapi');
    expect(await dirExists(openapiDir)).toBe(true);
    for (const f of openapiFiles) {
      expect(await fileExists(path.join(openapiDir, f)), `missing: ${f}`).toBe(true);
    }
    expect(await fileExists(path.join(openapiDir, 'README.md'))).toBe(true);
    // install: false — the operator is told to run `pnpm openapi:codegen` before the first commit (gco-devkit#659).
    expect(result.openapiCodegenPending).toBe(true);
  });

  it('go-only: scaffolds packages/openapi/ with all yaml stubs + README', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'go-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { go: ['svc'] },
      databases: {},
      install: false,
      git: false,
    });

    const openapiDir = path.join(targetDir, 'packages', 'openapi');
    expect(await dirExists(openapiDir)).toBe(true);
    for (const f of openapiFiles) {
      expect(await fileExists(path.join(openapiDir, f)), `missing: ${f}`).toBe(true);
    }
    expect(await fileExists(path.join(openapiDir, 'README.md'))).toBe(true);
    // install: false — the operator is told to run `pnpm openapi:codegen` before the first commit (gco-devkit#659).
    expect(result.openapiCodegenPending).toBe(true);
  });

  it('website-only: does NOT create packages/openapi/ (gate fires)', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'fe-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(path.join(targetDir, 'packages', 'openapi'))).toBe(false);
    // install: false — no OpenAPI consumer, so nothing to generate and no notice (gco-devkit#659).
    expect(result.openapiCodegenPending).toBe(false);
  });

  it('worker scaffold: each yaml parses with its expected top-level shape', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'parse-check',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });

    const openapiDir = path.join(targetDir, 'packages', 'openapi');
    // config.yaml is the @galanov-and-co/openapi-toolkit COMPONENT-GRAPH
    // config (`{ components: [...] }`) — NOT an OpenAPI document. The three
    // spec files (server/edge/common.yaml) ARE OpenAPI documents.
    const config = parseYaml(await readText(path.join(openapiDir, 'config.yaml'))) as Record<
      string,
      unknown
    >;
    expect(Array.isArray(config['components']), 'config.yaml must be a component graph').toBe(true);
    for (const f of ['server.yaml', 'edge.yaml', 'common.yaml']) {
      const parsed = parseYaml(await readText(path.join(openapiDir, f))) as Record<string, unknown>;
      expect(parsed, `failed to parse: ${f}`).toBeTruthy();
      expect(typeof parsed['openapi'], `missing openapi: in ${f}`).toBe('string');
      expect(
        String(parsed['openapi']).startsWith('3.0.'),
        `${f} must be an OpenAPI 3.0.x document`,
      ).toBe(true);
    }
  });
});

// ─── 7. Pre-flight checks ─────────────────────────────────────────────────────

describe('createProject — pre-flight checks', () => {
  it('throws when targetDir exists and is non-empty', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await mkdir(targetDir, { recursive: true });
    // Write a file to make the directory non-empty
    const { writeFile } = await import('node:fs/promises');
    await writeFile(path.join(targetDir, 'existing-file.txt'), 'hello', 'utf-8');

    await expect(
      createProject({
        projectName: 'clash',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/not empty/);
  });

  it('succeeds when targetDir exists but is empty', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await mkdir(targetDir, { recursive: true });

    await expect(
      createProject({
        projectName: 'empty-dir',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: {},
        databases: {},
        install: false,
        git: false,
      }),
    ).resolves.not.toThrow();
  });

  it('creates targetDir when it does not exist', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'new-dir',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    expect(await dirExists(targetDir)).toBe(true);
  });
});

// ─── 8. Project-wide lefthook hooks ──────────────────────────────────────────

interface LefthookCommand {
  root?: string;
  glob?: string;
  run?: string;
  stage_fixed?: boolean;
}

interface LefthookSection {
  parallel?: boolean;
  commands: Record<string, LefthookCommand>;
}

interface LefthookDoc {
  'pre-commit': LefthookSection;
  'pre-push': LefthookSection;
}

describe('createProject — project-wide lefthook hooks', () => {
  it(
    'website + worker: openapi-codegen-check appears exactly once; main-page-weight present',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'fs-test',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'], worker: ['api'] },
        databases: {},
        install: false,
        git: false,
      });

      const content = await readText(path.join(targetDir, 'lefthook.yml'));
      const parsed = parseYaml(content) as LefthookDoc;

      // Exactly one openapi-codegen-check under pre-commit.commands
      const openapiOccurrences = content.match(/openapi-codegen-check:/g) ?? [];
      expect(openapiOccurrences).toHaveLength(1);
      expect(parsed['pre-commit'].commands['openapi-codegen-check']).toEqual({
        glob: 'packages/openapi/{config,server,edge,common}.yaml',
        run: 'pnpm openapi:codegen:check',
      });

      // Exactly one main-page-weight under pre-push.commands
      const perfOccurrences = content.match(/main-page-weight:/g) ?? [];
      expect(perfOccurrences).toHaveLength(1);
      expect(parsed['pre-push'].commands['main-page-weight']).toEqual({
        root: 'website/main',
        glob: 'website/main/src/*',
        run: 'pnpm run build && pnpm performance:page-weight',
      });

      // gco-doctor still present
      expect(parsed['pre-push'].commands['gco-doctor']).toBeDefined();
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    'website-only: no openapi-codegen-check, but page-weight present',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'fe-only',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { website: ['main'] },
        databases: {},
        install: false,
        git: false,
      });

      const parsed = parseYaml(await readText(path.join(targetDir, 'lefthook.yml'))) as LefthookDoc;

      expect(parsed['pre-commit'].commands['openapi-codegen-check']).toBeUndefined();
      expect(parsed['pre-push'].commands['main-page-weight']).toBeDefined();
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it(
    'go-only: openapi-codegen-check present, no page-weight',
    async () => {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);

      await createProject({
        projectName: 'go-only',
        org: 'test-org',
        domain: 'test.dev',
        targetDir,
        components: { go: ['payments'] },
        databases: {},
        install: false,
        git: false,
      });

      const content = await readText(path.join(targetDir, 'lefthook.yml'));
      const parsed = parseYaml(content) as LefthookDoc;

      expect(parsed['pre-commit'].commands['openapi-codegen-check']).toBeDefined();
      expect(content).not.toMatch(/-page-weight:/);
    },
    FULL_CREATE_TIMEOUT_MS,
  );

  it('two workers: openapi-codegen-check appears exactly once (dedup on second add)', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'two-workers',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api', 'notifications'] },
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    const occurrences = content.match(/openapi-codegen-check:/g) ?? [];
    expect(occurrences).toHaveLength(1);
  });

  it('root-only (no components): no openapi-codegen-check and no page-weight', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'root-only',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });

    const content = await readText(path.join(targetDir, 'lefthook.yml'));
    expect(content).not.toContain('openapi-codegen-check');
    expect(content).not.toMatch(/-page-weight:/);
    // gco-doctor present from template
    expect(content).toContain('gco-doctor');
  });
});

/**
 * The pair `gco-doctor`'s `expo-notifier` rule reads together, asserted by
 * RUNNING THAT RULE rather than by restating its logic here.
 *
 * WHY THIS EXISTS. Two assertions covered the halves and neither covered the
 * pair: the run-tier `gco-doctor` row runs against `full-multi-stack`, which HAS a
 * mobile component, and the workflow test above asserts the caller is absent
 * from a non-mobile scaffold but never ran the rule. So a scaffold that emitted
 * the catalog unconditionally while gating the caller on mobile satisfied both
 * and still failed a REQUIRED check from birth, on every non-mobile shape.
 *
 * The rule is imported from `tools/gco-doctor` directly: a local re-derivation
 * of "does this workspace declare an expo-bearing catalog" is exactly the kind
 * of restatement that can agree with itself while disagreeing with the rule that
 * actually gates the pull request.
 */
describe('expo-notifier — the catalog and its notifier caller', () => {
  async function scaffoldAndGrade(components: Record<string, string[]>) {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'my-product',
      org: 'test-org',
      domain: 'my-product.dev',
      targetDir,
      components,
      databases: {},
      install: false,
      git: false,
    });
    const workspace = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
    return {
      targetDir,
      expoCatalog: expoBearingCatalogs(workspace).length > 0,
      caller: await fileExists(path.join(targetDir, '.github', 'workflows', 'expo-adoptable.yml')),
      findings: await expoNotifierRule.run(targetDir, {} as never),
    };
  }

  it.each([
    ['website-only', { website: ['main'] }, false],
    ['worker-only', { worker: ['api'] }, false],
    ['go-only', { go: ['svc'] }, false],
    ['root-only', {}, false],
    ['mobile-only', { mobile: ['app'] }, true],
    ['website + mobile', { website: ['main'], mobile: ['app'] }, true],
  ] as [string, Record<string, string[]>, boolean][])(
    '%s — catalogs.expo ⟺ a mobile component, and expo-notifier is clean',
    async (_label, components, expectExpo) => {
      const { expoCatalog, caller, findings } = await scaffoldAndGrade(components);

      // The biconditional itself. Asserted in BOTH directions on purpose: an
      // Expo catalog with no caller is the error expo-notifier raises, and a caller with no
      // catalog is a mobile workflow shipped into a project that cannot use it.
      expect(expoCatalog, 'catalogs.expo presence').toBe(expectExpo);
      expect(caller, 'notifier caller presence').toBe(expectExpo);

      expect(
        findings,
        `a freshly scaffolded project must satisfy expo-notifier from birth; ` +
          `got:\n${findings.map((f) => `${f.file}:${f.line} ${f.message}`).join('\n')}`,
      ).toEqual([]);
    },
    120_000,
  );

  it(
    'add mobile brings the catalogs with it, so expo-notifier stays clean',
    async () => {
      // `create` renders `pnpm-workspace.yaml` once and `add` never re-renders it,
      // so gating the catalog on components put the burden on the add path. Without
      // `ensureNamedCatalogs` this scaffold gains a mobile component referencing
      // `catalog:expo` (24 keys) and `catalog:mobile` (6) that the workspace does
      // not declare — an install that cannot resolve.
      const { targetDir, expoCatalog } = await scaffoldAndGrade({ website: ['main'] });
      expect(expoCatalog, 'precondition: no Expo catalog before the add').toBe(false);

      await addComponent('mobile', 'app', { projectRoot: targetDir, skipInstall: true });

      const workspace = await readText(path.join(targetDir, 'pnpm-workspace.yaml'));
      expect(expoBearingCatalogs(workspace).length, 'catalogs.expo after add').toBeGreaterThan(0);
      const parsed = parseYaml(workspace) as {
        catalogs?: Record<string, Record<string, string>>;
      };
      expect(parsed.catalogs?.['mobile'], 'catalogs.mobile after add').toBeTruthy();
      expect(
        await fileExists(path.join(targetDir, '.github', 'workflows', 'expo-adoptable.yml')),
        'notifier caller after add',
      ).toBe(true);
      expect(await expoNotifierRule.run(targetDir, {} as never)).toEqual([]);
    },
    FULL_CREATE_TIMEOUT_MS,
  );
});

describe('createProject — durableObjects', () => {
  it('creates each host beside the HTTP workers, with the class named after it', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'hosts',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      durableObjects: ['tenant', 'chat-room'],
      databases: {},
      install: false,
      git: false,
    });

    const spec = (await readJson(path.join(targetDir, '.gco.spec.json'))) as {
      components: unknown[];
    };
    expect(spec.components).toEqual([
      { type: 'worker', name: 'api', path: 'edge/workers/api' },
      {
        type: 'worker',
        name: 'tenant',
        path: 'edge/workers/tenant',
        role: 'durable-object',
        classes: ['Tenant'],
      },
      {
        type: 'worker',
        name: 'chat-room',
        path: 'edge/workers/chat-room',
        role: 'durable-object',
        classes: ['ChatRoom'],
      },
    ]);
    const room = path.join(targetDir, 'edge/workers/chat-room');
    expect(await readText(path.join(room, 'src/classes.generated.ts'))).toContain(
      "export { ChatRoom } from '#/chat-room.js';",
    );
    expect(await readText(path.join(room, 'src/chat-room.ts'))).toContain(
      "export class ChatRoom extends ObjectShell<'welcome', ChatRoom> {",
    );
    expect(await readText(path.join(room, 'wrangler.toml'))).toContain('[exports.ChatRoom]');
    expect(await readText(path.join(targetDir, 'edge/workers/api/src/index.ts'))).not.toContain(
      'classes.generated',
    );
  });

  it('binds the only D1 to the HTTP worker and not to the host', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    await createProject({
      projectName: 'hosts',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { worker: ['api'] },
      durableObjects: ['tenant'],
      databases: { d1: ['main'] },
      install: false,
      git: false,
    });

    const spec = (await readJson(path.join(targetDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown }[];
    };
    expect(spec.components.map((c) => [c.name, c.bindings])).toEqual([
      ['api', [{ kind: 'd1', to: 'main' }]],
      ['tenant', undefined],
    ]);
    expect(await readText(path.join(targetDir, 'edge/workers/tenant/wrangler.toml'))).not.toContain(
      'DB_MAIN',
    );
  });

  it('refuses a host named like another component, or one whose class cannot be, before writing anything', async () => {
    for (const [durableObjects, message] of [
      [['api'], 'Duplicate component name "api" for type "worker".'],
      [
        ['env'],
        '--durable-object env: its class would be "Env" is a name every host already uses.',
      ],
    ] as const) {
      const targetDir = makeTargetDir();
      tempDirs.push(targetDir);
      await expect(
        createProject({
          projectName: 'hosts',
          org: 'test-org',
          domain: 'test.dev',
          targetDir,
          components: { worker: ['api'] },
          durableObjects: [...durableObjects],
          databases: {},
          install: false,
          git: false,
        }),
      ).rejects.toThrow(message);
      expect(await fileExists(targetDir)).toBe(false);
    }
  });
});

describe('createProject — a project whose only worker is a host, then an HTTP worker added', () => {
  /** What the project holds of the OpenAPI wiring an HTTP worker or a go service brings. */
  async function openapiWiring(root: string): Promise<Record<string, unknown>> {
    const pkg = (await readJson(path.join(root, 'package.json'))) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const lefthook = parseYaml(await readText(path.join(root, 'lefthook.yml'))) as {
      'pre-commit'?: { commands?: Record<string, unknown> };
    };
    return {
      package: await fileExists(path.join(root, 'packages/openapi')),
      workspace: (await readText(path.join(root, 'pnpm-workspace.yaml'))).includes(
        'packages/openapi',
      ),
      ci: await fileExists(path.join(root, '.github/workflows/openapi-ci.yml')),
      scripts: Object.keys(pkg.scripts).filter((name) => name.startsWith('openapi:')).length > 0,
      toolkit: pkg.devDependencies['@galanov-and-co/openapi-toolkit'] !== undefined,
      hook: lefthook['pre-commit']?.commands?.['openapi-codegen-check'] !== undefined,
      client: (await readText(path.join(root, 'mobile/app/src/utils/api-clients.ts'))).includes(
        'generated/clients/',
      ),
    };
  }

  /** Every check the project's CI runs maps to a script, and every `COPY` source its Dockerfiles name exists. */
  async function expectCiAndCopiesHold(root: string): Promise<void> {
    expect((await checkCiMapping(root)).violations).toEqual([]);
    expect(await findDanglingComposeBuildRefs(root)).toEqual([]);
  }

  it('gives a host-only project no OpenAPI package, CI or client, and an HTTP worker added after it all of them', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'hosts',
      org: 'test-org',
      domain: 'test.dev',
      targetDir,
      components: { website: ['main'], mobile: ['app'] },
      durableObjects: ['tenant'],
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });

    expect(await openapiWiring(targetDir)).toEqual({
      package: false,
      workspace: false,
      ci: false,
      scripts: false,
      toolkit: false,
      hook: false,
      client: false,
    });
    expect(await fileExists(path.join(targetDir, 'packages/README.md'))).toBe(true);
    const host = path.join(targetDir, 'edge/workers/tenant');
    const hostPkg = (await readJson(path.join(host, 'package.json'))) as {
      scripts: object;
      dependencies: object;
      devDependencies: object;
    };
    const hostScripts = Object.keys(hostPkg.scripts);
    expect(
      hostScripts.filter((name) => name.startsWith('openapi:') || name === 'bundle-size:check'),
    ).toEqual([]);
    // The HTTP parts are gated by role: no Hono and no OpenAPI tooling; zod stays for the env schema.
    expect(
      [...Object.keys(hostPkg.dependencies), ...Object.keys(hostPkg.devDependencies)].filter(
        (name) => /hono|openapi|orval/.test(name),
      ),
    ).toEqual([]);
    expect(Object.keys(hostPkg.dependencies)).toContain('zod');
    const caller = parseYaml(
      await readText(path.join(targetDir, '.github/workflows/worker-tenant-ci.yml')),
    ) as {
      jobs: { ci: { with: Record<string, unknown> } };
    };
    expect(caller.jobs.ci.with).toMatchObject({
      'has-openapi': false,
      'has-bundle-size': false,
      'has-object-migrations': true,
    });
    await expectCiAndCopiesHold(targetDir);

    await addComponent('worker', 'api', { projectRoot: targetDir, skipInstall: true });

    expect(await openapiWiring(targetDir)).toEqual({
      package: true,
      workspace: true,
      ci: true,
      scripts: true,
      toolkit: true,
      hook: true,
      client: true,
    });
    const config = parseYaml(
      await readText(path.join(targetDir, 'packages/openapi/config.yaml')),
    ) as {
      components: { name: string; api?: { openapi: string } }[];
    };
    expect(config.components.find((c) => c.api?.openapi === 'edge.yaml')?.name).toBe('worker-api');
    expect(config.components.map((c) => c.name)).not.toContain('worker-tenant');
    const apiCaller = parseYaml(
      await readText(path.join(targetDir, '.github/workflows/worker-api-ci.yml')),
    ) as {
      jobs: { ci: { with: Record<string, unknown> } };
    };
    expect(apiCaller.jobs.ci.with['has-openapi']).toBeUndefined();
    expect(apiCaller.jobs.ci.with['has-bundle-size']).toBeUndefined();
    expect(apiCaller.jobs.ci.with['has-object-migrations']).toBeUndefined();
    await expectCiAndCopiesHold(targetDir);
  }, 240_000);
});
