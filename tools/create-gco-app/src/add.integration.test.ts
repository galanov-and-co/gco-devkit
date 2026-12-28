/**
 * Integration tests for addComponent().
 *
 * Each test sets up a minimal fixture project in a temp directory, calls
 * addComponent() directly, and asserts the expected files and config changes.
 */
import { execFileSync } from 'node:child_process';
import { cp, mkdir, rm, readdir, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import semver from 'semver';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import { scriptBlock } from '@galanov-and-co/issues';
import {
  addBinding,
  addComponent,
  addDatabase,
  addDurableObject,
  addI18n,
  addI18nNotice,
  addSchema,
  ensureDockerIgnoreEntries,
  SMOKE_TEST,
  workerRoutesNotice,
} from './add.js';
import { createProject } from './create.js';
import { readCheckedManifest } from './manifest/read.js';
import { updateRootPackageJson } from './scaffold/update-root-package-json.js';
import { describePostgresMigrateCatalogChange, planCatalog } from './scaffold/project-files/workspace.js';
import { UPGRADE_HOWTO_URL } from './dependencies/upgrade-howto.js';
import { NEEDED_FLOORS } from './dependencies/needed-floors.js';
import { getDependencySources } from './dependencies/sources.js';
import { isExactVersion } from './dependencies/catalog-shape.js';
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK, RELEASE_END_MARK } from './generated/marks.js';

// `planCatalog` runs as written; the catalog oracle below reads the names each `add` hands it.
vi.mock('./scaffold/project-files/workspace.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./scaffold/project-files/workspace.js')>();
  return { ...actual, planCatalog: vi.fn(actual.planCatalog) };
});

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
 * The scaffold's own postgres-migrate pin, the value `add` writes into a project's catalog. Each case below runs on
 * that exact pin, so a case that expects it fails here first when the catalog does not hold one.
 */
async function postgresMigratePin(): Promise<string> {
  const pin = (await getDependencySources()).catalog['@galanov-and-co/postgres-migrate'];
  if (!isExactVersion(pin)) throw new Error(`the template catalog pins postgres-migrate to ${String(pin)}, not exactly`);
  return pin;
}

/** Minimal fixture package.json (project name + npm metadata only) */
const FIXTURE_PACKAGE_JSON = {
  name: 'test-project',
  version: '0.0.1',
};

/** Minimal fixture .gco.spec.json */
const FIXTURE_SPEC = {
  org: 'test-org',
  domain: 'test.example.com',
  components: [],
  databases: [],
  i18n: { defaultLocale: 'en', maxTier: 1 },
};

/** The `i18n/` a created project starts with, which `add` runs `gco-i18n sync` against. */
const ROOT_I18N = path.join(import.meta.dirname, '../templates/root/i18n');

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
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

/** The project's catalog as it stands, with `edit` applied to its entries. */
async function editCatalog(edit: (catalog: Record<string, string>) => void): Promise<void> {
  const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
  const workspace = parseYaml(await readText(wsPath)) as { catalog: Record<string, string> };
  edit(workspace.catalog);
  await writeFile(wsPath, stringifyYaml(workspace), 'utf-8');
}

/** A package installed at the project root, as far as a version lookup reads one. */
async function installAtRoot(name: string, version: string): Promise<void> {
  const dir = path.join(tmpDir, 'node_modules', ...name.split('/'));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name, version }), 'utf-8');
}

const I18N_CLI = '@galanov-and-co/i18n-cli';
/** This checkout's i18n-cli, the one create-gco-app bundles. */
const BUNDLED_I18N_CLI = path.join(import.meta.dirname, '../../i18n-cli');
const BUNDLED_I18N_CLI_MAJOR = semver.major(
  (JSON.parse(readFileSync(path.join(BUNDLED_I18N_CLI, 'package.json'), 'utf-8')) as { version: string }).version,
);
/** A release of the bundled tool's major that is never the bundled one. */
const OTHER_I18N_CLI = `${BUNDLED_I18N_CLI_MAJOR}.999.0`;

/** The bundled i18n-cli's code installed at the project root as release `OTHER_I18N_CLI`, with its dependencies. */
async function installOtherI18nCli(): Promise<void> {
  await installAtRoot(I18N_CLI, OTHER_I18N_CLI);
  const dir = path.join(tmpDir, 'node_modules', ...I18N_CLI.split('/'));
  const pkg = JSON.parse(await readText(path.join(BUNDLED_I18N_CLI, 'package.json'))) as object;
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, version: OTHER_I18N_CLI }), 'utf-8');
  await cp(path.join(BUNDLED_I18N_CLI, 'dist'), path.join(dir, 'dist'), { recursive: true });
  await symlink(path.join(BUNDLED_I18N_CLI, 'node_modules'), path.join(dir, 'node_modules'));
}

/** Every file under `dir` with its content, every link with its target, and every directory, by relative path. */
async function treeOf(dir: string): Promise<Record<string, string>> {
  const tree: Record<string, string> = {};
  // One directory at a time: a recursive `readdir` also lists what a link leads to, and the link `installOtherI18nCli`
  // makes leads into pnpm's store, whose links form cycles.
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isSymbolicLink()) tree[rel] = `(link) ${await readlink(full)}`;
      else if (entry.isDirectory()) {
        tree[rel] = '(directory)';
        await walk(full);
      } else tree[rel] = await readText(full);
    }
  };
  await walk(dir);
  return tree;
}

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.join(tmpdir(), `create-gco-app-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(tmpDir, { recursive: true });

  // Write minimal fixture package.json + spec
  await writeFile(
    path.join(tmpDir, 'package.json'),
    JSON.stringify(FIXTURE_PACKAGE_JSON, null, 2),
    'utf-8',
  );
  await writeFile(
    path.join(tmpDir, '.gco.spec.json'),
    JSON.stringify(FIXTURE_SPEC, null, 2),
    'utf-8',
  );
  await cp(ROOT_I18N, path.join(tmpDir, 'i18n'), { recursive: true });
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

// ──────────────────────────────────────────────────────────────
// 1. add website main
// ──────────────────────────────────────────────────────────────

describe('add website main', () => {
  it.each([
    ['api', '/api'],
    ['server', '/server'],
    ['edge', '/edge'],
  ])('refuses a website named %s, the reserved %s prefix, before writing it', async (name, prefix) => {
    await expect(addComponent('website', name, { projectRoot: tmpDir })).rejects.toThrow(
      new RegExp(`"${name}" is reserved.*${prefix}`),
    );
    expect(existsSync(path.join(tmpDir, 'website', name))).toBe(false);
  });

  it('creates website/main/ directory with template files', async () => {
    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'website',
      name: 'main',
      path: 'website/main',
    });

    // Component directory must exist
    const componentDir = path.join(tmpDir, 'website', 'main');
    expect(await fileExists(componentDir)).toBe(true);

    // package.json should exist (rendered from package.json.eta)
    expect(await fileExists(path.join(componentDir, 'package.json'))).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Dockerfile'))).toBe(true);
    // A full component add: ~3.4 s locally, but 67 s on a loaded fleet runner, past vitest's 60 s default
    // (gco-devkit#1848, sibling of gco-devkit#1845), so it gets a loaded-runner budget.
  }, 180_000);

  it('updates pnpm-workspace.yaml with the website component path', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
    expect(await fileExists(wsPath)).toBe(true);

    const content = await readText(wsPath);
    expect(content).toContain('website/main');
    expect(content).not.toContain('website/*');
  });

  it('updates compose.yaml with website service', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('main');
    expect(content).toContain('website/main/Dockerfile');
  });

  it('writes CI workflow files', async () => {
    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'website-main-ci.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });

  it('updates release-please-config.json', async () => {
    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    const configPath = path.join(tmpDir, '.github', 'release-please-config.json');
    expect(await fileExists(configPath)).toBe(true);

    const config = await readJson(configPath) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;
    expect(packages['website/main']).toBeDefined();
    expect((packages['website/main'] as Record<string, string>)['release-type']).toBe('node');
    // No config existed, so `updateReleasePlease` created it — and must give it the label
    // every release pull request needs to pass the `Issue Reference` check.
    expect(config['extra-label']).toBe('bot');
    expect(result.releaseLabelWarning).toBe(null);
  });

  it('gives a pre-existing config with no extra-label the bot label', async () => {
    // A project scaffolded before the label existed: packages, and no `extra-label`.
    const configPath = path.join(tmpDir, '.github', 'release-please-config.json');
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({ packages: { 'edge/workers/api': { 'release-type': 'node', component: 'worker-api' } } }, null, 2) + '\n',
      'utf-8',
    );

    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    const config = await readJson(configPath) as Record<string, unknown>;
    expect(config['extra-label']).toBe('bot');
    expect(Object.keys(config['packages'] as Record<string, unknown>).sort()).toEqual([
      'edge/workers/api',
      'website/main',
    ]);
    expect(result.releaseLabelWarning).toBe(null);
  });

  it('leaves an owner-written extra-label that lacks bot alone, and warns', async () => {
    const configPath = path.join(tmpDir, '.github', 'release-please-config.json');
    await mkdir(path.dirname(configPath), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify({ 'extra-label': 'release', packages: {} }, null, 2) + '\n',
      'utf-8',
    );

    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    const config = await readJson(configPath) as Record<string, unknown>;
    expect(config['extra-label']).toBe('release');
    expect(Object.keys(config['packages'] as Record<string, unknown>)).toEqual(['website/main']);
    expect(result.releaseLabelWarning).toBe(
      'release-please-config.json sets "extra-label": "release", which does not include "bot": ' +
        'every release pull request in this repository will fail the required Issue Reference ' +
        'check. Add "bot" to extra-label.',
    );
  });

  it('emits the Issue Reference caller', async () => {
    const result = await addComponent('website', 'main', { projectRoot: tmpDir });

    const relPath = path.join('.github', 'workflows', 'issue-reference.yml');
    expect(result.workflowFiles).toContain(relPath);
    const caller = parseYaml(await readText(path.join(tmpDir, relPath))) as Record<string, unknown>;
    expect({
      on: caller['on'],
      permissions: caller['permissions'],
      jobs: caller['jobs'],
    }).toEqual({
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
    });
  });

  it('updates .release-please-manifest.json', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const manifestPath = path.join(tmpDir, '.release-please-manifest.json');
    expect(await fileExists(manifestPath)).toBe(true);

    const manifest = await readJson(manifestPath) as Record<string, string>;
    expect(manifest['website/main']).toBe('0.0.0');
  });

  it('updates lefthook.yml with website hooks', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const lefthookPath = path.join(tmpDir, 'lefthook.yml');
    expect(await fileExists(lefthookPath)).toBe(true);

    const content = await readText(lefthookPath);
    expect(content).toContain('main-format');
    expect(content).toContain('main-lint-code');
    expect(content).toContain('main-lint-css');
    expect(content).toContain('main-test-unit');
    expect(content).toContain('main-lint-tsc');
    expect(content).toContain('main-lint-astro');
    expect(content).toContain('main-lint-svelte');
  });

  it('appends component to components list in .gco.spec.json', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as { type: string; name: string; path: string }[];

    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({ type: 'website', name: 'main', path: 'website/main' });

    // package.json should not gain a gco-scaffold field
    const pkg = await readJson(path.join(tmpDir, 'package.json')) as Record<string, unknown>;
    expect(pkg['gco-scaffold']).toBeUndefined();
  });
});

// ──────────────────────────────────────────────────────────────
// 1b. a second website takes the first off the root base
// ──────────────────────────────────────────────────────────────

/**
 * `addComponent` renders a component against the graph as it stood when it was
 * added, so the project's first website is always rendered as the sole one and
 * gets `base: '/'`. When a second website arrives, the first has to move onto
 * its own prefix — otherwise the two disagree about who owns the domain root,
 * silently, in a file nobody rereads after `add` prints success.
 *
 * `createProject` scaffolds components THROUGH `addComponent`, so this is not
 * an `add`-only concern; the create path takes the same transition.
 */
describe('addComponent — a second website rebases the first', () => {
  async function readBasePair(name: string): Promise<{ base: string; outDir: string }> {
    const source = await readText(
      path.join(tmpDir, 'website', name, 'astro.config.ts'),
    );
    const base = /^\s*base: '([^']*)',$/m.exec(source);
    const outDir = /^\s*outDir: '([^']*)',$/m.exec(source);
    if (!base || !outDir) {
      throw new Error(`website/${name}/astro.config.ts is missing base or outDir`);
    }
    return { base: base[1]!, outDir: outDir[1]! };
  }

  it('flips the existing website from the root base to its own prefix', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    // Precondition, asserted rather than assumed: the sole website owns `/`.
    expect(await readBasePair('main')).toEqual({ base: '/', outDir: 'dist/' });

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(await readBasePair('main')).toEqual({
      base: '/main',
      outDir: 'dist/main/',
    });
    expect(await readBasePair('admin')).toEqual({
      base: '/admin',
      outDir: 'dist/admin/',
    });

    // The rewrite is reported, not silent — these are generated files a live
    // project may have hand-edited.
    expect(result.rebasedFiles).toContain('website/main/astro.config.ts');
  });

  it('updates the starter smoke test for each component it covers, and keeps an edited one', async () => {
    const projectRoot = path.join(tmpDir, 'app');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: projectRoot,
      components: {},
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const smokePath = path.join(projectRoot, SMOKE_TEST);
    const empty = await readText(smokePath);
    expect(empty).toContain('test.skip(');

    expect((await addComponent('go', 'server', { projectRoot, skipGoModTidy: true })).smokeTest).toBe('updated');
    expect(await readText(smokePath)).toContain("request.get('/server/health')");

    // A project whose Go service came while `add` left this file alone.
    await writeFile(smokePath, empty, 'utf-8');
    expect((await addComponent('website', 'main', { projectRoot })).smokeTest).toBe('updated');
    const updated = await readText(smokePath);
    expect(updated).toContain("page.goto('/en/')");
    // The home page's heading is the site's name, not the website folder's.
    const { config } = JSON.parse(await readText(path.join(projectRoot, 'website/main/package.json'))) as {
      config: { PROJECT_NAME: string };
    };
    expect(config.PROJECT_NAME).toBe('test-project');
    expect(updated).toContain(`getByRole('heading', { name: '${config.PROJECT_NAME}' })`);
    expect(updated).toContain("request.get('/server/health')");
    expect(updated).not.toContain('test.skip(');

    // The second website moves the first one's address.
    const edited = `${updated}// ours\n`;
    await writeFile(smokePath, edited, 'utf-8');
    expect((await addComponent('website', 'admin', { projectRoot })).smokeTest).toBe('kept');
    expect(await readText(smokePath)).toBe(edited);
    // A third changes nothing there.
    expect((await addComponent('website', 'docs', { projectRoot })).smokeTest).toBeUndefined();
  }, 120_000);

  it('brings back only the peer allowance a website needs, with its comment, and keeps one the project has', async () => {
    const projectRoot = path.join(tmpDir, 'app');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: projectRoot,
      components: {},
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
    const rendered = await readText(wsPath);
    const block = /^peerDependencyRules:\n(?: .*\n)+/m.exec(rendered)![0];
    // What the weekly job leaves of a project with no website.
    const without = rendered.replace(block, '');
    const allowances = async (): Promise<unknown> =>
      (parseYaml(await readText(wsPath)) as { peerDependencyRules?: { allowedVersions: unknown } }).peerDependencyRules
        ?.allowedVersions;

    await writeFile(wsPath, without, 'utf-8');
    await addComponent('go', 'server', { projectRoot, skipGoModTidy: true });
    expect(await allowances()).toBeUndefined();

    await addComponent('website', 'main', { projectRoot });
    expect(await allowances()).toEqual({ 'eslint-plugin-jsx-a11y>eslint': '10' });
    const restored = /^peerDependencyRules:\n(?: .*\n)+/m.exec(await readText(wsPath))![0];
    expect(restored).toContain('RETIRE: ');
    expect(block.startsWith(restored)).toBe(true);

    await writeFile(wsPath, (await readText(wsPath)).replace(restored, restored.replace("'10'", "'10 || 11'")), 'utf-8');
    await addComponent('website', 'admin', { projectRoot });
    expect(await allowances()).toEqual({ 'eslint-plugin-jsx-a11y>eslint': '10 || 11' });
  }, 120_000);

  it('gives an added worker its own smoke test, and touches no e2e file the project has', async () => {
    const projectRoot = path.join(tmpDir, 'app');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: projectRoot,
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const e2e = (name: string): string => path.join(projectRoot, 'e2e', name);
    const userSmoke = await readText(e2e('smoke.e2e.test.ts'));
    await writeFile(e2e('jobs.smoke.e2e.test.ts'), '// mine\n', 'utf-8');

    const added = await addComponent('worker', 'api', { projectRoot });
    const kept = await addComponent('worker', 'jobs', { projectRoot });
    // A host serves no HTTP, so it has no health endpoint to check.
    await addDurableObject('tenant', { projectRoot });

    expect(added.scaffoldedFiles).toContain('e2e/api.smoke.e2e.test.ts');
    const smoke = await readText(e2e('api.smoke.e2e.test.ts'));
    expect(smoke).toContain("test('api worker health endpoint responds @smoke'");
    expect(smoke).toContain("request.get('/edge/api/health')");
    expect(kept.scaffoldedFiles).not.toContain('e2e/jobs.smoke.e2e.test.ts');
    expect(await readText(e2e('jobs.smoke.e2e.test.ts'))).toBe('// mine\n');
    expect(await fileExists(e2e('tenant.smoke.e2e.test.ts'))).toBe(false);
    expect(await readText(e2e('smoke.e2e.test.ts'))).toBe(userSmoke);
  }, 120_000);

  it('reports a generated wrangler.toml whose root route becomes stale after rebase', async () => {
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: path.join(tmpDir, 'app'),
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const projectRoot = path.join(tmpDir, 'app');
    const wranglerPath = path.join(projectRoot, 'website', 'main', 'wrangler.toml');
    await writeFile(wranglerPath, 'run_worker_first = ["/"]\n', 'utf-8');

    const result = await addComponent('website', 'admin', { projectRoot });

    expect(result.staleAfterRebase).toContain('website/main/wrangler.toml');
    // Reported rather than rewritten: its content is derived by the user's mode
    // switch and the CLI must not silently replace a checked-in deployment file.
    expect(await readText(wranglerPath)).toContain('run_worker_first = ["/"]');
  }, 120_000);

  it('reports nothing stale when nothing was rebased', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.staleAfterRebase).toEqual([]);
  });

  it('reports nothing stale for a file the project does not have', async () => {
    // The other branch of the same report: a rebase DID happen, so the list is
    // consulted, but the user owns `e2e/` and may have deleted or renamed the
    // starter test. Reporting a path that is not there — or worse, throwing the
    // way the re-render list does — would be a failure invented by the tool.
    await addComponent('website', 'main', { projectRoot: tmpDir });
    expect(await fileExists(path.join(tmpDir, 'e2e', 'smoke.e2e.test.ts'))).toBe(false);

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(result.rebasedFiles.length).toBeGreaterThan(0);
    expect(result.staleAfterRebase).toEqual([]);
  });

  it('deletes the build output the rebased website emitted under the old base', async () => {
    // Astro cleans the outDir it is CONFIGURED with. After the rebase that is
    // `dist/main/`, so a `dist/` built under `base: '/'` survives the next
    // `pnpm build` untouched — and `[assets] directory = "dist"` would publish
    // that stale full copy of the site at the domain root.
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const distDir = path.join(tmpDir, 'website', 'main', 'dist');
    await mkdir(path.join(distDir, '_astro'), { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html>root base</html>', 'utf-8');
    await writeFile(path.join(distDir, 'robots.txt'), 'Sitemap: /sitemap-index.xml', 'utf-8');
    await writeFile(path.join(distDir, '_astro', 'app.css'), 'body{}', 'utf-8');

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(await fileExists(distDir)).toBe(false);
    // Reported, not silent — the user did not ask for a deletion.
    expect(result.removedBuildOutput).toEqual(['website/main/dist']);
  });

  it('deletes the unedited staging `_headers` of the rebased website: the build writes the rule', async () => {
    // Cloudflare reads `_headers` only at the assets root. Under `dist/main/` the old file would
    // be ignored and served as a public asset, so each website's build writes the rule instead.
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const headersPath = path.join(tmpDir, 'website', 'main', 'public', '_headers');
    expect(await readText(headersPath)).toContain('X-Robots-Tag: noindex');

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(result.removedFiles).toEqual(['website/main/public/_headers']);
    expect(await fileExists(headersPath)).toBe(false);
    expect(await fileExists(path.join(tmpDir, 'website', 'admin', 'public', '_headers'))).toBe(
      false,
    );
    expect(result.staleAfterRebase).toEqual([]);
    for (const name of ['main', 'admin']) {
      expect(
        await readText(path.join(tmpDir, 'website', name, 'astro.config.ts')),
      ).toContain('stagingNoindexHeaders(pkg.config.STAGING_SITE_URL)');
      // The callers are re-rendered for every website, so the moved one verifies its new path too.
      expect(
        await readText(
          path.join(tmpDir, '.github', 'workflows', `website-${name}-deploy-production.yml`),
        ),
      ).toContain(`verify-url: https://test.example.com/${name}/`);
    }
  });

  it('writes the files the re-rendered astro.config imports into a website scaffolded before them', async () => {
    // A project made before `staging-headers.ts` existed: the rebase re-renders `astro.config.ts`
    // with its import, so without the file the website would not build.
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const configDir = path.join(tmpDir, 'website', 'main', 'src', 'config');
    const helper = path.join(configDir, 'staging-headers.ts');
    const helperTest = path.join(configDir, 'staging-headers.unit.test.ts');
    await rm(helper);
    await rm(helperTest);

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(
      await readText(path.join(tmpDir, 'website', 'main', 'astro.config.ts')),
    ).toContain("import { stagingNoindexHeaders } from './src/config/staging-headers.ts';");
    expect(await readText(helper)).toContain('export function stagingNoindexHeaders');
    expect(await fileExists(helperTest)).toBe(true);
    expect(result.rebasedFiles).toEqual(
      expect.arrayContaining([
        'website/main/src/config/staging-headers.ts',
        'website/main/src/config/staging-headers.unit.test.ts',
      ]),
    );
  });

  it('leaves an existing staging-headers.ts alone on the rebase', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const helper = path.join(tmpDir, 'website', 'main', 'src', 'config', 'staging-headers.ts');
    const edited = `${await readText(helper)}// edited\n`;
    await writeFile(helper, edited, 'utf-8');

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(await readText(helper)).toBe(edited);
    expect(result.rebasedFiles).not.toContain('website/main/src/config/staging-headers.ts');
  });

  it('reports an edited staging `_headers` as stale instead of deleting it', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const headersPath = path.join(tmpDir, 'website', 'main', 'public', '_headers');
    await writeFile(headersPath, '/*\n  X-Frame-Options: DENY\n', 'utf-8');

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(result.removedFiles).toEqual([]);
    expect(result.staleAfterRebase).toContain('website/main/public/_headers');
    expect(await readText(headersPath)).toBe('/*\n  X-Frame-Options: DENY\n');
  });

  it('reports no removed build output when the website was never built', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(result.removedBuildOutput).toEqual([]);
  });

  it('leaves the build output of websites it does not rebase alone', async () => {
    // At 2 → 3 no existing base moves, so no existing `dist/` is stale. A
    // deletion here would destroy a build for nothing.
    await addComponent('website', 'main', { projectRoot: tmpDir });
    await addComponent('website', 'admin', { projectRoot: tmpDir });

    const distDir = path.join(tmpDir, 'website', 'main', 'dist', 'main');
    await mkdir(distDir, { recursive: true });
    await writeFile(path.join(distDir, 'index.html'), '<html>prefixed</html>', 'utf-8');

    const result = await addComponent('website', 'ops', { projectRoot: tmpDir });

    expect(result.removedBuildOutput).toEqual([]);
    expect(await fileExists(path.join(distDir, 'index.html'))).toBe(true);
  });

  it('carries every base-dependent file of the existing website, not just astro.config', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    await addComponent('website', 'admin', { projectRoot: tmpDir });

    const mainDir = path.join(tmpDir, 'website', 'main');

    expect(await readText(path.join(mainDir, 'public', 'robots.txt'))).toContain(
      '/main/sitemap-index.xml',
    );
    expect(await readText(path.join(mainDir, '.lighthouserc.cjs'))).toContain(
      "url: ['http://localhost/main/en/']",
    );
    const psi = (await readJson(path.join(mainDir, 'psi.config.json'))) as {
      urls: { url: string }[];
    };
    expect(psi.urls[0]!.url.endsWith('/main/en/')).toBe(true);
    expect(await readText(path.join(mainDir, 'visual', 'checks.ts'))).toContain("base: '/main'");
  });

  it('leaves the existing websites alone when a THIRD website arrives', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    await addComponent('website', 'admin', { projectRoot: tmpDir });

    // A hand edit that must survive: at 2 → 3 nothing about the existing
    // websites' base changes, so re-rendering them would only destroy work.
    const mainPkg = path.join(tmpDir, 'website', 'main', 'psi.config.json');
    await writeFile(mainPkg, '{"urls":[{"url":"https://edited.example/main/"}]}', 'utf-8');

    const result = await addComponent('website', 'ops', { projectRoot: tmpDir });

    expect(result.rebasedFiles).toEqual([]);
    expect(await readText(mainPkg)).toContain('https://edited.example/main/');
    expect(await readBasePair('main')).toEqual({ base: '/main', outDir: 'dist/main/' });
    expect(await readBasePair('ops')).toEqual({ base: '/ops', outDir: 'dist/ops/' });
  });

  it('does not rebase anything when the added component is not a website', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.rebasedFiles).toEqual([]);
    expect(await readBasePair('main')).toEqual({ base: '/', outDir: 'dist/' });
  });
});

// ──────────────────────────────────────────────────────────────
// 1c. a website with a domain of its own keeps its root
// ──────────────────────────────────────────────────────────────

/**
 * A website whose manifest entry records a `domain` serves at the root of that host, whatever the project's domain
 * holds: only the websites on the project's domain share it under `/<name>/`.
 */
describe('addComponent — a website with a domain of its own', () => {
  async function basePair(projectRoot: string, name: string): Promise<{ base: string; outDir: string }> {
    const source = await readText(path.join(projectRoot, 'website', name, 'astro.config.ts'));
    const base = /^\s*base: '([^']*)',$/m.exec(source);
    const outDir = /^\s*outDir: '([^']*)',$/m.exec(source);
    if (!base || !outDir) throw new Error(`website/${name}/astro.config.ts is missing base or outDir`);
    return { base: base[1]!, outDir: outDir[1]! };
  }

  it('serves at its own root, records the domain after its path, and moves no other website', async () => {
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: path.join(tmpDir, 'app'),
      components: { website: ['main'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const projectRoot = path.join(tmpDir, 'app');

    const result = await addComponent('website', 'account', { projectRoot, domain: 'account.example.org' });

    expect(await basePair(projectRoot, 'main')).toEqual({ base: '/', outDir: 'dist/' });
    expect(await basePair(projectRoot, 'account')).toEqual({ base: '/', outDir: 'dist/' });
    expect(result.rebasedFiles).toEqual([]);
    expect(result.removedFiles).toEqual([]);
    expect(result.staleAfterRebase).toEqual([]);
    // The stack now serves each website on `<name>.localhost`, so the smoke test's `/` no longer reaches `main`.
    expect(result.smokeTest).toBe('updated');

    const spec = (await readJson(path.join(projectRoot, '.gco.spec.json'))) as {
      components: Record<string, unknown>[];
    };
    const account = spec.components.find((c) => c['name'] === 'account');
    expect(Object.keys(account ?? {}).slice(0, 4)).toEqual(['type', 'name', 'path', 'domain']);
    expect(account?.['domain']).toBe('account.example.org');

    const accountDir = path.join(projectRoot, 'website', 'account');
    const pkg = (await readJson(path.join(accountDir, 'package.json'))) as { config: Record<string, string> };
    expect(pkg.config['PROD_SITE_URL']).toBe('https://account.example.org');
    expect(pkg.config['STAGING_SITE_URL']).toBe('https://staging.account.example.org');
    expect(await readText(path.join(accountDir, 'public', '_headers'))).toContain(
      'https://staging.account.example.org/*',
    );
    const wrangler = await readText(path.join(accountDir, 'src', 'config', 'templates', 'wrangler.static.template.toml'));
    expect(wrangler).toContain('routes = [ { pattern = "account.example.org/*", zone_name = "account.example.org" } ]');
    expect(wrangler).toContain(
      'routes = [ { pattern = "staging.account.example.org/*", zone_name = "account.example.org" } ]',
    );
  }, 120_000);

  it('names an e2e helper that reads no domain, and leaves it as it is', async () => {
    const helper = path.join(tmpDir, 'e2e', 'helpers', 'websites.ts');
    const reading = "base: declared.length === 1 ? '/' : `/${component.name}/`,\n";
    await mkdir(path.dirname(helper), { recursive: true });
    await writeFile(helper, reading);
    await addComponent('website', 'main', { projectRoot: tmpDir });

    // A website on the project's domain serves where the helper looks for it.
    expect((await addComponent('website', 'docs', { projectRoot: tmpDir })).staleAfterRebase).not.toContain(
      'e2e/helpers/websites.ts',
    );
    expect(
      (await addComponent('website', 'account', { projectRoot: tmpDir, domain: 'account.example.org' })).staleAfterRebase,
    ).toEqual(['e2e/helpers/websites.ts']);
    expect(await readText(helper)).toBe(reading);
  });

  it('rebases the website alone on the project domain when a second one arrives there', async () => {
    await addComponent('website', 'account', { projectRoot: tmpDir, domain: 'account.example.org' });
    await addComponent('website', 'main', { projectRoot: tmpDir });
    expect(await basePair(tmpDir, 'main')).toEqual({ base: '/', outDir: 'dist/' });

    const result = await addComponent('website', 'admin', { projectRoot: tmpDir });

    expect(await basePair(tmpDir, 'main')).toEqual({ base: '/main', outDir: 'dist/main/' });
    expect(await basePair(tmpDir, 'admin')).toEqual({ base: '/admin', outDir: 'dist/admin/' });
    expect(await basePair(tmpDir, 'account')).toEqual({ base: '/', outDir: 'dist/' });
    expect(result.rebasedFiles).toContain('website/main/astro.config.ts');
    expect(result.rebasedFiles.filter((file) => file.startsWith('website/account/'))).toEqual([]);
  });

  it('names a subdomain of the project domain under the project zone', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    await addComponent('website', 'console', { projectRoot: tmpDir, domain: 'console.test.example.com' });

    const wrangler = await readText(
      path.join(tmpDir, 'website', 'console', 'src', 'config', 'templates', 'wrangler.static.template.toml'),
    );
    expect(wrangler).toContain(
      'routes = [ { pattern = "console.test.example.com/*", zone_name = "test.example.com" } ]',
    );
    const production = await readText(
      path.join(tmpDir, '.github', 'workflows', 'website-console-deploy-production.yml'),
    );
    // A subdomain has no `www.` of its own to redirect, and the site answers at its origin.
    expect(production).not.toContain('expect-www-redirect');
    expect(production).not.toContain('verify-url');
  });

  // The generated API client calls the relative `/edge/<worker>`, so a website on a host of its own reaches the
  // project's Workers only where they are routed on that host too.
  const edgeRoutes = (hosts: readonly (readonly [string, string])[]): string =>
    `routes = [\n${hosts.map(([host, zone]) => `    { pattern = "${host}/edge/api/*", zone_name = "${zone}" }`).join(',\n')}\n]`;

  it('routes a Worker added later on every website host', async () => {
    await addComponent('website', 'www', { projectRoot: tmpDir });
    await addComponent('website', 'signin', { projectRoot: tmpDir, domain: 'account.test.example.com' });
    await addComponent('website', 'console', { projectRoot: tmpDir, domain: 'console.example.org' });

    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.workerRoutesToAdd).toEqual([]);
    const wrangler = await readText(path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml'));
    expect(wrangler).toContain(
      edgeRoutes([
        ['staging.test.example.com', 'test.example.com'],
        ['staging.account.test.example.com', 'test.example.com'],
        ['staging.console.example.org', 'console.example.org'],
      ]),
    );
    expect(wrangler).toContain(
      edgeRoutes([
        ['test.example.com', 'test.example.com'],
        ['account.test.example.com', 'test.example.com'],
        ['console.example.org', 'console.example.org'],
      ]),
    );
  });

  it('names the routes an existing Worker lacks on a website host added later', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const before = await readText(path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml'));
    expect(before).toContain(edgeRoutes([['test.example.com', 'test.example.com']]));

    const result = await addComponent('website', 'console', { projectRoot: tmpDir, domain: 'console.example.org' });

    expect(result.workerRoutesToAdd).toEqual([
      {
        file: path.join('edge', 'workers', 'api', 'wrangler.toml'),
        staging: '{ pattern = "staging.console.example.org/edge/api/*", zone_name = "console.example.org" }',
        production: '{ pattern = "console.example.org/edge/api/*", zone_name = "console.example.org" }',
      },
    ]);
    // The user's wrangler.toml is named, never rewritten.
    expect(await readText(path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml'))).toBe(before);
    expect(workerRoutesNotice(result.component, result.workerRoutesToAdd)).toContain('[env.production] routes: { pattern = "console.example.org/edge/api/*"');
    // A website on the project's domain needs no route the Worker lacks.
    expect((await addComponent('website', 'www', { projectRoot: tmpDir })).workerRoutesToAdd).toEqual([]);
  });

  it.each([
    ['worker', 'api', 'api.example.org', 'Only a website has a domain of its own'],
    ['website', 'docs', 'test.example.com', "is the project's --domain"],
    ['website', 'docs', 'staging.test.example.com', "is the staging host of the project"],
    ['website', 'docs', 'Docs.Example.org', 'is not a host name'],
    ['website', 'docs', 'localhost', 'is not a host name'],
  ] as const)('refuses %s %s with domain %s', async (type, name, domain, message) => {
    await expect(addComponent(type, name, { projectRoot: tmpDir, domain })).rejects.toThrow(message);
    expect(await fileExists(path.join(tmpDir, type === 'worker' ? 'edge/workers' : 'website', name))).toBe(false);
  });

  it('refuses a domain another website holds', async () => {
    await addComponent('website', 'account', { projectRoot: tmpDir, domain: 'account.example.org' });

    await expect(
      addComponent('website', 'signin', { projectRoot: tmpDir, domain: 'account.example.org' }),
    ).rejects.toThrow('is website "account"\'s domain already');
  });
});

// ──────────────────────────────────────────────────────────────
// 1c. release.yml's text after the end mark survives add
// ──────────────────────────────────────────────────────────────

describe("addComponent — release.yml's text after the end mark", () => {
  it('keeps a product job after the end mark byte for byte below the new end mark', async () => {
    const projectRoot = path.join(tmpDir, 'app');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: projectRoot,
      components: { website: ['web'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const releasePath = path.join(projectRoot, '.github', 'workflows', 'release.yml');
    const created = await readText(releasePath);
    expect(created.endsWith(`${RELEASE_END_MARK}\n`)).toBe(true);

    // Trailing spaces and a blank line are kept as written, not normalised.
    const productJob = [
      '',
      '  # A job the product owns, after the generated part.',
      '  notify:',
      '    needs: [release]',
      "    runs-on: ${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}",
      '    timeout-minutes: 5',
      '    steps:',
      '      - run: echo released  ',
      '',
    ].join('\n');
    await writeFile(releasePath, created + productJob, 'utf-8');

    await addComponent('website', 'docs', { projectRoot });

    const after = await readText(releasePath);
    expect(after.slice(after.indexOf(RELEASE_END_MARK))).toBe(`${RELEASE_END_MARK}\n${productJob}`);
  }, 120_000);
});

describe("addComponent — the root README's language paragraphs", () => {
  const languages = (readme: string) => readme.slice(readme.indexOf('## Languages'), readme.indexOf('## Dev Stack'));
  const create = (dir: string, components: { website?: string[]; mobile?: string[] }) =>
    createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: dir,
      components,
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });

  it('writes what create writes for the same components, once', async () => {
    const created = path.join(tmpDir, 'created');
    const added = path.join(tmpDir, 'added');
    await create(created, { website: ['main'], mobile: ['app'] });
    await create(added, { mobile: ['app'] });

    const first = await addComponent('website', 'main', { projectRoot: added });
    const second = await addComponent('website', 'docs', { projectRoot: added });

    expect([first.readmeParagraphAdded, second.readmeParagraphAdded]).toEqual([true, false]);
    expect(languages(await readText(path.join(added, 'README.md')))).toBe(
      languages(await readText(path.join(created, 'README.md'))),
    );
  }, 240_000);
});

describe('addComponent — release permissions', () => {
  it("gains packages: write in release.yml's generated part when add brings the first artifact", async () => {
    await addComponent('mobile', 'app', { projectRoot: tmpDir });
    const releasePath = path.join(tmpDir, '.github', 'workflows', 'release.yml');
    const permissions = async (): Promise<Record<string, string>> =>
      (parseYaml(await readText(releasePath)) as { permissions: Record<string, string> }).permissions;
    expect((await permissions())['packages']).toBeUndefined();
    const productJob = '\n  notify:\n    needs: [release]\n    permissions:\n      contents: read\n    runs-on: x\n';
    await writeFile(releasePath, (await readText(releasePath)) + productJob, 'utf-8');

    await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect((await permissions())['packages']).toBe('write');
    const after = await readText(releasePath);
    expect(after.indexOf('packages: write')).toBeLessThan(after.indexOf(RELEASE_END_MARK));
    expect(after.slice(after.indexOf(RELEASE_END_MARK))).toBe(`${RELEASE_END_MARK}\n${productJob}`);
  });
});

describe('addDatabase — workflows', () => {
  it('add database d1 writes its CI caller and the release migrations, as add database postgres does', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    await addDatabase('d1', 'audit', { projectRoot: tmpDir });

    const workflows = path.join(tmpDir, '.github', 'workflows');
    expect((await readText(path.join(workflows, 'd1-audit-ci.yml'))).split('\n')[0]).toBe(
      '# generated by create-gco-app add — never hand-edit',
    );
    expect(await readText(path.join(workflows, 'release.yml'))).toContain('migrate-d1-staging:');
  });

  it('add database refuses an unmarked workflow file before writing anything', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await writeFile(path.join(tmpDir, '.github', 'workflows', 'release.yml'), 'name: mine\n', 'utf-8');
    const before = await treeOf(tmpDir);

    await expect(addDatabase('d1', 'audit', { projectRoot: tmpDir })).rejects.toThrow('.github/workflows/release.yml');
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

// ──────────────────────────────────────────────────────────────
// 2. add worker notifications
// ──────────────────────────────────────────────────────────────

describe('add worker notifications', () => {
  it('creates edge/workers/notifications/ directory', async () => {
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'worker',
      name: 'notifications',
      path: 'edge/workers/notifications',
    });

    const componentDir = path.join(tmpDir, 'edge', 'workers', 'notifications');
    expect(await fileExists(componentDir)).toBe(true);
    expect(await fileExists(path.join(componentDir, 'package.json'))).toBe(true);
  });

  it('updates pnpm-workspace.yaml with the worker component path', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('edge/workers/notifications');
    expect(content).not.toContain('edge/workers/*');
  });

  it('updates compose.yaml with worker service', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('notifications');
    expect(content).toContain('edge/workers/notifications');
  });

  it('updates lefthook.yml with worker hooks', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'lefthook.yml'));
    expect(content).toContain('notifications-format');
    expect(content).toContain('notifications-lint-code');
    expect(content).toContain('notifications-test-unit');
    expect(content).toContain('notifications-lint-tsc');
  });

  it('updates release-please with node type', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const config = await readJson(
      path.join(tmpDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;

    expect(packages['edge/workers/notifications']).toBeDefined();
    expect(
      (packages['edge/workers/notifications'] as Record<string, string>)['release-type'],
    ).toBe('node');
    expect(
      (packages['edge/workers/notifications'] as Record<string, string>)['component'],
    ).toBe('worker-notifications');
  });

  it('adds CI workflow for worker', async () => {
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'worker-notifications-ci.yml'),
    );
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'worker-deploy.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });

  it('appends worker component to manifest', async () => {
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as Record<string, string>[];

    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({
      type: 'worker',
      name: 'notifications',
      path: 'edge/workers/notifications',
    });
  });

  it('patches root package.json with openapi scripts + toolkit devDep on first worker add', async () => {
    // The root package.json.eta gates openapi:* scripts and the
    // @galanov-and-co/openapi-toolkit devDep on worker|go. In add mode the
    // template renders at project init with zero components, so the scripts
    // never appear — but the openapi-codegen-check lefthook hook is added
    // on the first worker. updateRootPackageJson closes that gap.
    await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    const pkg = (await readJson(path.join(tmpDir, 'package.json'))) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(pkg.scripts?.['openapi:codegen']).toBe('pnpm exec openapi-codegen');
    expect(pkg.scripts?.['openapi:codegen:check']).toBe(
      'pnpm exec openapi-codegen --check',
    );
    expect(pkg.scripts?.['openapi:manifest:check']).toBe(
      'pnpm exec openapi-manifest-check',
    );
    expect(pkg.devDependencies?.['@galanov-and-co/openapi-toolkit']).toBe(
      'catalog:',
    );
    expect(pkg.devDependencies?.['orval']).toBe('catalog:');
  });

  it('gives a project created with no worker both the toolkit and orval on add worker', async () => {
    // The toolkit takes orval as a peer (gco-devkit#1232): a root that declares the toolkit and no orval leaves the
    // peer to pnpm's auto-install, which can pick an orval whose exact `@orval/*` siblings are still inside the gate.
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: path.join(tmpDir, 'app'),
      components: { website: ['web'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    const projectRoot = path.join(tmpDir, 'app');
    const before = (await readJson(path.join(projectRoot, 'package.json'))) as {
      devDependencies?: Record<string, string>;
    };
    expect(before.devDependencies?.['@galanov-and-co/openapi-toolkit']).toBeUndefined();
    expect(before.devDependencies?.['orval']).toBeUndefined();

    await addComponent('worker', 'api', { projectRoot });

    const after = (await readJson(path.join(projectRoot, 'package.json'))) as {
      devDependencies?: Record<string, string>;
    };
    expect(after.devDependencies?.['@galanov-and-co/openapi-toolkit']).toBe('catalog:');
    expect(after.devDependencies?.['orval']).toBe('catalog:');
  }, 120_000);
});

// ──────────────────────────────────────────────────────────────
// 2b. worker + D1 database wiring
// ──────────────────────────────────────────────────────────────

describe('add durable-object', () => {
  const hostDir = () => path.join(tmpDir, 'edge', 'workers', 'tenant');
  const hostFile = (rel: string) => readText(path.join(hostDir(), rel));

  /** The `[exports.<Class>]` tables `wrangler.toml` declares, by class name, parsed whole. */
  async function exportedClasses(): Promise<string[]> {
    const config = parseToml(await hostFile('wrangler.toml')) as { exports?: Record<string, unknown> };
    return Object.keys(config.exports ?? {});
  }

  /** The region of `wrangler.toml` between the bindings marks. */
  async function region(): Promise<string> {
    const text = await hostFile('wrangler.toml');
    return text.slice(text.indexOf(BINDINGS_BEGIN_MARK), text.indexOf(BINDINGS_END_MARK));
  }

  it('creates a missing host with the class named after it, no HTTP app and no route', async () => {
    const result = await addDurableObject('tenant', { projectRoot: tmpDir });

    expect(result.created).toBe(true);
    // The new host is a released `node` package: the `add` CLI tells the user to write its release-deps.txt.
    expect(result.releaseDepsPending).toBe(true);
    expect(result.host).toEqual({
      type: 'worker',
      name: 'tenant',
      path: 'edge/workers/tenant',
      role: 'durable-object',
      classes: ['Tenant'],
    });
    expect(await hostFile('src/index.ts')).toContain("export * from '#/classes.generated.js';");
    expect(await hostFile('src/index.ts')).toContain('export default {} satisfies ExportedHandler<Env>;');
    expect(await hostFile('src/classes.generated.ts')).toContain("export { Tenant } from '#/tenant.js';");
    expect(await hostFile('src/tenant.ts')).toContain("export class Tenant extends ObjectShell<'welcome', Tenant> {");
    expect(await hostFile('src/tenant.ts')).toContain('async addItem(name: string)');
    expect(await hostFile('drizzle/Tenant.config.ts')).toContain("schema: ['./src/example/schema.ts']");
    expect((JSON.parse(await hostFile('drizzle/Tenant/meta/_journal.json')) as { entries: unknown[] }).entries).toHaveLength(2);
    expect(await hostFile('src/object-shell.ts')).toContain('export class ObjectShell');
    expect(await hostFile('src/worker.generated.ts')).toContain("export const classes = ['Tenant'] as const;");
    expect(await exportedClasses()).toEqual(['Tenant']);
    const config = parseToml(await hostFile('wrangler.toml')) as {
      exports: Record<string, unknown>;
      env: Record<string, Record<string, unknown>>;
    };
    expect(config.exports['Tenant']).toEqual({ type: 'durable-object', storage: 'sqlite' });
    expect(config.env['staging']?.['routes']).toBeUndefined();
    expect(config.env['production']?.['routes']).toBeUndefined();
    expect(await fileExists(path.join(hostDir(), 'src/greeting'))).toBe(false);
    expect(await fileExists(path.join(hostDir(), 'src/index.ts.eta'))).toBe(false);
  });

  it('creates a missing host with --class as its only class: no class named after the host', async () => {
    const result = await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });

    expect(result).toMatchObject({ created: true, addedClass: 'Room' });
    expect(result.host.classes).toEqual(['Room']);
    expect(await hostFile('src/room.ts')).toContain("export class Room extends ObjectShell<'welcome', Room> {");
    expect(await hostFile('src/room.ts')).toContain('async addItem(name: string)');
    expect(await fileExists(path.join(hostDir(), 'src/tenant.ts'))).toBe(false);
    expect(await exportedClasses()).toEqual(['Room']);
  });

  /** The files `add durable-object --class Room` writes for the class: its module, schema, drizzle files and test. */
  const ROOM_CLASS_FILES = [
    'edge/workers/tenant/src/room.ts',
    'edge/workers/tenant/src/room/schema.ts',
    'edge/workers/tenant/drizzle/Room.config.ts',
    'edge/workers/tenant/drizzle/Room/meta/_journal.json',
    'edge/workers/tenant/drizzle/Room/migrations.js',
    'edge/workers/tenant/drizzle/Room/migrations.d.ts',
    'edge/workers/tenant/tests/room.unit.test.ts',
  ];

  it('adds a class to an existing host, changing only the class files, the generated file, the classes module and the region', async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);
    const regionBefore = await region();

    const result = await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });

    expect(result).toMatchObject({ created: false, addedClass: 'Room' });
    expect([...result.writtenFiles].sort()).toEqual(
      [
        'edge/workers/tenant/src/classes.generated.ts',
        ...ROOM_CLASS_FILES,
        'edge/workers/tenant/src/worker.generated.ts',
        'edge/workers/tenant/wrangler.toml',
      ].sort(),
    );
    const after = await treeOf(tmpDir);
    const changed = Object.keys({ ...before, ...after }).filter((rel) => before[rel] !== after[rel]);
    expect(changed.sort()).toEqual(
      [
        '.gco.spec.json',
        'edge/workers/tenant/src/classes.generated.ts',
        ...ROOM_CLASS_FILES,
        // The directories the class's files are the first in.
        'edge/workers/tenant/drizzle/Room',
        'edge/workers/tenant/drizzle/Room/meta',
        'edge/workers/tenant/src/room',
        'edge/workers/tenant/src/worker.generated.ts',
        'edge/workers/tenant/wrangler.toml',
      ].sort(),
    );
    const outside = (text: string) => text.replace(text.slice(text.indexOf(BINDINGS_BEGIN_MARK), text.indexOf(BINDINGS_END_MARK)), '');
    const wranglerRel = 'edge/workers/tenant/wrangler.toml';
    expect(outside(after[wranglerRel]!)).toBe(outside(before[wranglerRel]!));
    expect(await region()).not.toBe(regionBefore);
    expect(await exportedClasses()).toEqual(['Tenant', 'Room']);
    expect(await hostFile('src/room.ts')).toContain('export class Room extends ObjectShell {');
    expect(await hostFile('drizzle/Room.config.ts')).toContain("out: './drizzle/Room'");
    expect(JSON.parse(await hostFile('drizzle/Room/meta/_journal.json'))).toMatchObject({ entries: [] });
  });

  it("keeps a module already at the added class's path, and names it as kept", async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    const own = "export { Room } from './rooms/room.js';\n";
    await writeFile(path.join(hostDir(), 'src/room.ts'), own);
    await mkdir(path.join(hostDir(), 'drizzle'), { recursive: true });
    await writeFile(path.join(hostDir(), 'drizzle/Room.config.ts'), '// own\n');

    const result = await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });

    expect(result.keptFiles).toEqual(['edge/workers/tenant/src/room.ts']);
    expect(result.writtenFiles).not.toContain('edge/workers/tenant/src/room.ts');
    expect(result.writtenFiles).not.toContain('edge/workers/tenant/drizzle/Room.config.ts');
    expect(result.writtenFiles).toContain('edge/workers/tenant/drizzle/Room/migrations.d.ts');
    expect(await hostFile('src/room.ts')).toBe(own);
    expect(await hostFile('drizzle/Room.config.ts')).toBe('// own\n');
  });

  it('keeps an [exports.OldRoom] tombstone written outside the region, and the file parses', async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    const wranglerPath = path.join(hostDir(), 'wrangler.toml');
    const text = await readText(wranglerPath);
    const tombstone = '[exports.OldRoom]\ntype = "durable-object"\nstorage = "sqlite"\n\n';
    await writeFile(wranglerPath, text.replace(BINDINGS_BEGIN_MARK, `${tombstone}${BINDINGS_BEGIN_MARK}`), 'utf-8');

    await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });

    const next = await readText(wranglerPath);
    expect(next.indexOf(tombstone)).toBeGreaterThan(-1);
    expect(next.indexOf(tombstone)).toBeLessThan(next.indexOf(BINDINGS_BEGIN_MARK));
    expect((await exportedClasses()).sort()).toEqual(['OldRoom', 'Room', 'Tenant']);
  });

  it('drops a class removed from "classes" from the generated file, the classes module and the region, keeping its module', async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });
    const specPath = path.join(tmpDir, '.gco.spec.json');
    const spec = (await readJson(specPath)) as { components: { name: string; classes?: string[] }[] };
    spec.components.find((c) => c.name === 'tenant')!.classes = ['Room'];
    await writeFile(specPath, JSON.stringify(spec, null, 2), 'utf-8');
    const tenantModule = await hostFile('src/tenant.ts');

    const result = await addDurableObject('tenant', { projectRoot: tmpDir });

    expect(result.addedClass).toBeUndefined();
    // An existing host was enrolled when it was created: nothing new to pin.
    expect(result.releaseDepsPending).toBe(false);
    expect(result.host.classes).toEqual(['Room']);
    expect(await exportedClasses()).toEqual(['Room']);
    expect(await hostFile('src/classes.generated.ts')).not.toContain('Tenant');
    expect(await hostFile('src/worker.generated.ts')).toContain("export const classes = ['Room'] as const;");
    expect(await hostFile('src/tenant.ts')).toBe(tenantModule);
    const reread = (await readJson(specPath)) as { components: { name: string; classes?: string[] }[] };
    expect(reread.components.find((c) => c.name === 'tenant')!.classes).toEqual(['Room']);
  });

  it('leaves every class module byte-identical on a re-run, with or without --class', async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });
    const edited = "import { DurableObject } from 'cloudflare:workers';\n\nexport class Tenant extends DurableObject {\n  // the product's own\n}\n";
    await writeFile(path.join(hostDir(), 'src/tenant.ts'), edited, 'utf-8');
    const room = await hostFile('src/room.ts');

    await addDurableObject('tenant', { projectRoot: tmpDir });
    await addDurableObject('tenant', { projectRoot: tmpDir, className: 'Room' });

    expect(await hostFile('src/tenant.ts')).toBe(edited);
    expect(await hostFile('src/room.ts')).toBe(room);
    expect(await exportedClasses()).toEqual(['Tenant', 'Room']);
  });

  it('refuses an HTTP worker, a bad class name and a class whose module another class holds, before writing', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDurableObject('tenant', { projectRoot: tmpDir, className: 'HttpCache' });
    const before = await treeOf(tmpDir);

    await expect(addDurableObject('api', { projectRoot: tmpDir })).rejects.toThrow(/it is an HTTP worker/);
    await expect(addDurableObject('tenant', { projectRoot: tmpDir, className: 'room' })).rejects.toThrow(
      /"room" is not a class name/,
    );
    await expect(addDurableObject('tenant', { projectRoot: tmpDir, className: 'Env' })).rejects.toThrow(
      /"Env" is a name every host already uses/,
    );
    await expect(addDurableObject('tenant', { projectRoot: tmpDir, className: 'HTTPCache' })).rejects.toThrow(
      /class "HttpCache" already lives in src\/http-cache\.ts/,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

describe('worker wrangler.toml gets DB binding when D1 database exists', () => {
  it('wrangler.toml references the D1 database by name', async () => {
    // Add D1 database first so it's visible when worker is scaffolded
    // A D1 database releases no node package, so it leaves no release-deps.txt to pin.
    expect((await addDatabase('d1', 'main', { projectRoot: tmpDir })).releaseDepsPending).toBe(false);
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    const wranglerPath = path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml');
    expect(await fileExists(wranglerPath)).toBe(true);

    const content = await readText(wranglerPath);
    expect(content).toContain('binding = "DB_MAIN"');
    expect(content).toContain('main-db');
    expect(content).toContain('public/migrations');
  });
});

// ──────────────────────────────────────────────────────────────
// 2c. Component ↔ DB binding model (theme C + E)
// ──────────────────────────────────────────────────────────────

describe('component-to-database binding model', () => {
  it('binds a new host to no D1, even the only one in the project', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    const result = await addDurableObject('tenant', { projectRoot: tmpDir });

    expect(result.host.bindings).toBeUndefined();
    expect(await readText(path.join(tmpDir, 'edge', 'workers', 'tenant', 'wrangler.toml'))).not.toContain('DB_MAIN');
  });

  it('implicit-binds a worker to the only D1 in the project', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.component.bindings).toEqual([{ kind: 'd1', to: 'main' }]);

    const spec = (await readJson(path.join(tmpDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown[] }[];
    };
    expect(spec.components[0]!.bindings).toEqual([{ kind: 'd1', to: 'main' }]);
  });

  it('implicit-binds a go service to the only postgres in the project', async () => {
    // A Postgres database enrolls a released node package, so its release-deps.txt is pending.
    expect((await addDatabase('postgres', 'main', { projectRoot: tmpDir })).releaseDepsPending).toBe(true);
    const result = await addComponent('go', 'svc', { projectRoot: tmpDir });

    expect(result.component.databases).toEqual(['main']);

    // A bound component is not reported as ambiguously unbound.
    expect(result.ambiguouslyUnbound).toBeNull();
  });

  it("runs the go service's CI on a change to the Postgres package it binds, after add binding too", async () => {
    // No Postgres database yet: `add go` scaffolds a stateless service.
    await addComponent('go', 'svc', { projectRoot: tmpDir });
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    const paths = async (): Promise<string[] | undefined> =>
      (parseYaml(await readText(path.join(tmpDir, '.github', 'workflows', 'go-svc-ci.yml'))) as {
        on: { pull_request: { paths?: string[] } };
      }).on.pull_request.paths;
    expect(await paths()).not.toContain('server/postgres/main/**');

    const before = await treeOf(path.join(tmpDir, '.github', 'workflows'));
    await addBinding('svc', { to: 'main' }, { projectRoot: tmpDir });
    expect(await paths()).toContain('server/postgres/main/**');
    const after = await treeOf(path.join(tmpDir, '.github', 'workflows'));
    expect(Object.keys(after).filter((file) => after[file] !== before[file])).toEqual(['go-svc-ci.yml']);
  });

  // A binding renders cmd/main.go again, and the example route's code is generated from a spec that `add` never changes.
  it.each([
    { service: 'that serves the example route: main.go still serves it', address: { area: 'user' }, greeting: 'example' },
    { service: 'whose project deleted the example', address: { area: 'user' }, greeting: 'none' },
    { service: 'with no public address, whose project deleted the example', address: { internal: true }, greeting: 'none' },
    { service: 'from before areas, which never had the example', address: {}, greeting: 'none' },
    { service: "from before areas, with a greeting module of the project's own", address: {}, greeting: 'own' },
  ] as const)('binds a go service $service', async ({ address, greeting }) => {
    await addComponent('go', 'svc', { projectRoot: tmpDir, ...address });
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    const service = path.join(tmpDir, 'server/svc');
    const moduleDir = path.join(service, 'modules/greeting');
    if (greeting !== 'example') await rm(moduleDir, { recursive: true });
    if (greeting === 'own') {
      await mkdir(moduleDir);
      await writeFile(path.join(moduleDir, 'facade.go'), 'package greeting\n');
    }
    const modules = await treeOf(path.join(service, 'modules'));

    await addBinding('svc', { to: 'main' }, { projectRoot: tmpDir });

    const main = await readText(path.join(service, 'cmd/main.go'));
    expect(main).toContain('database.Open(');
    expect(/greeting/i.test(main), 'main.go serves the example route').toBe(greeting === 'example');
    expect(await treeOf(path.join(service, 'modules'))).toEqual(modules);
  });

  const specPath = (): string => path.join(tmpDir, '.gco.spec.json');

  it('refuses a second Postgres database by name and leaves the project as it was', async () => {
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    await addComponent('go', 'svc', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addDatabase('postgres', 'audit', { projectRoot: tmpDir })).rejects.toThrow(
      'This project has Postgres database "main", and "audit" would be a second: a project has one Postgres ' +
        'database, as a hub tenant has one database. Give a new module a schema in "main" instead ' +
        '(create-gco-app add schema main <schema>). A component that needs a Postgres database of its own ' +
        'belongs in a second app.',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('adds D1 databases beside the Postgres one, including one that shares its name', async () => {
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });

    const spec = JSON.parse(await readText(specPath())) as { databases: { type: string; name: string }[] };
    expect(spec.databases.map((d) => `${d.type}/${d.name}`)).toEqual(['postgres/main', 'd1/main', 'd1/audit']);
  });

  it('routes the first go service at /server and a later one at /server/<name>, and a binding keeps them', async () => {
    await addComponent('go', 'api', { projectRoot: tmpDir });
    await addComponent('go', 'jobs', { projectRoot: tmpDir });
    const rules = async () => {
      const compose = parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as {
        services: Record<string, { labels: string[] }>;
      };
      return ['api', 'jobs'].map((name) =>
        compose.services[`go-${name}`]?.labels.find((l) => l.startsWith(`traefik.http.routers.go-${name}.rule=`)),
      );
    };
    const expected = [
      'traefik.http.routers.go-api.rule=PathRegexp(`^/server(/|$)`)',
      'traefik.http.routers.go-jobs.rule=PathRegexp(`^/server/jobs(/|$)`)',
    ];
    expect(await rules()).toEqual(expected);
    expect(await readText(path.join(tmpDir, 'server/jobs/cmd/main.go'))).toContain('const apiPrefix = "/server/jobs"\n');

    // Binding re-emits each service through updateComposeForComponent; the prefix must not move.
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    await addBinding('api', { to: 'main' }, { projectRoot: tmpDir });
    await addBinding('jobs', { to: 'main' }, { projectRoot: tmpDir });
    expect(await rules()).toEqual(expected);
    // Binding re-renders main.go too; each keeps its own prefix.
    expect(await readText(path.join(tmpDir, 'server/api/cmd/main.go'))).toContain('const apiPrefix = "/server"\n');
    expect(await readText(path.join(tmpDir, 'server/jobs/cmd/main.go'))).toContain('const apiPrefix = "/server/jobs"\n');
  });

  describe('add with an area, in a project from before areas', () => {
    const at = (file: string): string => path.join(tmpDir, file);
    const labels = async (key: string): Promise<string[] | undefined> =>
      (parseYaml(await readText(at('compose.yaml'))) as { services: Record<string, { labels?: string[] }> }).services[key]
        ?.labels;
    /** `packages/openapi/config.yaml`'s components, by name. */
    const configured = async (): Promise<Record<string, { api?: object; calls?: string[] }>> => {
      const { components } = parseYaml(await readText(at('packages/openapi/config.yaml'))) as {
        components: { name: string; api?: object; calls?: string[] }[];
      };
      return Object.fromEntries(components.map((c) => [c.name, c]));
    };
    /** The files that hold the address of the project's own components. */
    const OLD_FILES = [
      'server/server/cmd/main.go',
      'edge/workers/api/src/index.ts',
      'edge/workers/api/wrangler.toml',
      'packages/openapi/server.yaml',
      'packages/openapi/edge.yaml',
    ];

    it('changes no address the project has: a new API serves beside them, and an internal component nowhere', async () => {
      for (const [type, name] of [['website', 'main'], ['mobile', 'app'], ['go', 'server'], ['worker', 'api']] as const) {
        await addComponent(type, name, { projectRoot: tmpDir });
      }
      const before = await Promise.all(OLD_FILES.map((file) => readText(at(file))));
      const routed = [await labels('go-server'), await labels('worker-api')];
      const entries = await configured();

      const added = await addComponent('worker', 'user-api', { projectRoot: tmpDir, area: 'user' });

      expect(await Promise.all(OLD_FILES.map((file) => readText(at(file))))).toEqual(before);
      expect([await labels('go-server'), await labels('worker-api')]).toEqual(routed);
      expect(routed.flat()).toEqual(
        expect.arrayContaining([
          'traefik.http.routers.go-server.rule=PathRegexp(`^/server(/|$)`)',
          'traefik.http.routers.worker-api.rule=PathRegexp(`^/edge/api(/|$)`)',
        ]),
      );
      expect(await labels('worker-user-api')).toContain(
        'traefik.http.routers.worker-user-api.rule=PathRegexp(`^/api/user(/|$)`)',
      );

      const now = await configured();
      expect(now['go-server']).toEqual(entries['go-server']);
      expect(now['worker-api']).toEqual(entries['worker-api']);
      expect(now['worker-user-api']?.api).toEqual({ openapi: 'user.yaml', prefix: '/api/user' });
      expect(now['mobile-app']?.calls).toEqual(['go-server', 'worker-api', 'worker-user-api']);
      expect(now['website-main']?.calls).toEqual(['go-server', 'worker-api']);
      // The callers' files list every address, so an add with a new one writes them again and names them.
      expect(added.rewiredFiles).toEqual([
        'website/main/src/config/dev-proxy.ts',
        'mobile/app/src/utils/api-clients.ts',
        'mobile/app/tests/api-clients.unit.test.ts',
      ]);
      const proxy = await readText(at('website/main/src/config/dev-proxy.ts'));
      for (const prefix of ['/server', '/edge/api', '/api/user']) expect(proxy).toContain(`prefix: '${prefix}'`);

      const callers = ['website/main/src/config/dev-proxy.ts', 'mobile/app/src/utils/api-clients.ts'];
      const listed = await Promise.all(callers.map((file) => readText(at(file))));
      const internal = await addComponent('worker', 'owner-api', { projectRoot: tmpDir, internal: true });

      expect(internal.rewiredFiles).toEqual([]);
      expect(await Promise.all(callers.map((file) => readText(at(file))))).toEqual(listed);
      expect(((await labels('worker-owner-api')) ?? []).join('\n')).not.toContain('.rule=');
      expect(await readText(at('edge/workers/owner-api/wrangler.toml'))).not.toMatch(/^routes\b/m);
      expect((await configured())['worker-owner-api']).toEqual({ name: 'worker-owner-api', path: 'edge/workers/owner-api' });
      expect(await fileExists(at('edge/workers/owner-api/openapi.yaml'))).toBe(true);
      expect(await fileExists(at('e2e/owner-api.smoke.e2e.test.ts'))).toBe(false);
    }, 120_000);

    it('lists the new API in an unedited dev proxy, the one from before areas included, and names an edited one', async () => {
      /** What every website was given before areas. */
      const oldProxy = await readText(
        path.resolve(import.meta.dirname, '../acceptance/fixtures/website-before-areas/dev-proxy.ts.txt'),
      );
      const proxies = ['old', 'edited'].map((name) => `website/${name}/src/config/dev-proxy.ts`);
      await addComponent('website', 'old', { projectRoot: tmpDir });
      await addComponent('website', 'edited', { projectRoot: tmpDir });
      await writeFile(at(proxies[0]!), oldProxy);
      const edited = oldProxy.replace("'^/edge/'", "'^/api/environment/'");
      await writeFile(at(proxies[1]!), edited);

      const added = await addComponent('worker', 'user-api', { projectRoot: tmpDir, area: 'user' });
      expect(added.rewiredFiles).toEqual([proxies[0]]);
      expect(added.keptDevProxies).toEqual([proxies[1]]);
      expect(await readText(at(proxies[0]!))).toContain("prefix: '/api/user'");
      expect(await readText(at(proxies[1]!))).toBe(edited);

      const next = await addComponent('worker', 'owner-api', { projectRoot: tmpDir, area: 'owner' });
      expect(next.rewiredFiles).toEqual([proxies[0]]);
      expect(await readText(at(proxies[0]!))).toContain("prefix: '/api/owner'");
      await writeFile(at(proxies[0]!), `${await readText(at(proxies[0]!))}// ours\n`);
      const last = await addComponent('worker', 'ops-api', { projectRoot: tmpDir, area: 'ops' });
      expect(last.keptDevProxies).toEqual(proxies);
      expect(await readText(at(proxies[0]!))).toMatch(/\/\/ ours\n$/);
    });

    it("takes an entry of config.yaml at a component's path as its own, whatever the project named it", async () => {
      await addComponent('mobile', 'mobile', { projectRoot: tmpDir });
      await addComponent('worker', 'api', { projectRoot: tmpDir });
      const config = at('packages/openapi/config.yaml');
      const named = (await readText(config))
        .replaceAll('worker-api', 'worker-main')
        .replace('name: mobile-mobile', 'name: mobile-nightly');
      await writeFile(config, named);

      await addComponent('worker', 'user-api', { projectRoot: tmpDir, area: 'user' });
      await addComponent('website', 'www', { projectRoot: tmpDir });

      const entries = await configured();
      expect(Object.keys(entries)).toEqual(['worker-main', 'worker-user-api', 'website-www', 'mobile-nightly']);
      expect(entries['mobile-nightly']?.calls).toEqual(['worker-main', 'worker-user-api']);
      expect(entries['website-www']?.calls).toEqual(['worker-main', 'worker-user-api']);
    });
  });

  it('leaves a spec written before its component, and an entry of config.yaml edited by hand, as they are', async () => {
    await addComponent('worker', 'environment-api', { projectRoot: tmpDir });
    const configPath = path.join(tmpDir, 'packages/openapi/config.yaml');
    const edited = (await readText(configPath)).replace('/edge/environment-api', '/api/environment');
    await writeFile(configPath, edited);
    const specPath = path.join(tmpDir, 'packages/openapi/user.yaml');
    const contract = "openapi: 3.0.4 # ours\npaths:\n  '/v1/me':\n    get: {}\n";
    await writeFile(specPath, contract);

    const added = await addComponent('worker', 'user-api', { projectRoot: tmpDir, area: 'user' });

    expect(added.keptSpec).toBe('packages/openapi/user.yaml');
    expect(added.scaffoldedFiles).not.toContain('packages/openapi/user.yaml');
    expect(await readText(specPath)).toBe(contract);
    const { components } = parseYaml(await readText(configPath)) as { components: { name: string; api?: object }[] };
    expect(components).toMatchObject([
      { name: 'worker-environment-api', api: { openapi: 'edge.yaml', prefix: '/api/environment' } },
      { name: 'worker-user-api', api: { openapi: 'user.yaml', prefix: '/api/user' } },
    ]);
  });

  describe("a nested area, checked against its parent's spec", () => {
    const parentSpec = (): string => path.join(tmpDir, 'packages/openapi/user.yaml');
    const nested = () => addComponent('go', 'sessions', { projectRoot: tmpDir, area: 'user/session' });
    beforeEach(() => addComponent('worker', 'user-api', { projectRoot: tmpDir, area: 'user' }));

    it("is added beside the parent's scaffolded paths", async () => {
      await nested();
      expect(await fileExists(path.join(tmpDir, 'packages/openapi/user.session.yaml'))).toBe(true);
    });

    it.each([
      ['a path of its name', "paths:\n  '/session/{id}': {}\n", /has a path that starts with \/session/],
      ['a path that starts with a parameter', "paths:\n  '/{tenant}/me': {}\n", /starts with \{tenant\}, a path parameter/],
      ['a spec that does not parse', 'paths: [unclosed\n', /Cannot parse packages\/openapi\/user\.yaml/],
      ['no spec', undefined, /packages\/openapi\/user\.yaml is missing/],
    ])('is refused for %s, before anything is written', async (_case, spec, refusal) => {
      if (spec === undefined) await rm(parentSpec());
      else await writeFile(parentSpec(), spec);
      const before = await treeOf(tmpDir);

      await expect(nested()).rejects.toThrow(refusal);

      expect(await treeOf(tmpDir)).toEqual(before);
    });
  });

  it('binds a second go service to the one Postgres database', async () => {
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    await addComponent('go', 'api', { projectRoot: tmpDir });
    const result = await addComponent('go', 'jobs', { projectRoot: tmpDir });
    expect(result.component.databases).toEqual(['main']);

    const compose = parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as Record<string, unknown>;
    const configs = compose['configs'] as Record<string, { content: string }>;
    for (const name of ['api', 'jobs']) {
      expect(configs[`go-${name}-primary-db-url`]?.content).toContain('postgres-main:5432/main_dev');
    }
  });

  describe('a hand-edited manifest with several Postgres databases', () => {
    /** Append Postgres databases to the manifest by hand, as `add database` no longer will. */
    async function handEdit(...names: string[]): Promise<Record<string, string>> {
      await addDatabase('postgres', 'main', { projectRoot: tmpDir });
      await addComponent('go', 'svc', { projectRoot: tmpDir });
      const spec = JSON.parse(await readText(specPath())) as { databases: unknown[] };
      for (const name of names) {
        spec.databases.push({ type: 'postgres', name, path: `server/postgres/${name}`, schemas: [name] });
        await mkdir(path.join(tmpDir, 'server/postgres', name), { recursive: true });
      }
      await writeFile(specPath(), JSON.stringify(spec, null, 2) + '\n');
      return treeOf(tmpDir);
    }

    it('is refused by every add, before any write', async () => {
      const before = await handEdit('audit');
      const refusal = /^\.gco\.spec\.json declares Postgres databases "main" and "audit":/;

      await expect(addDatabase('d1', 'cache', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      await expect(addSchema('main', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      await expect(addComponent('go', 'other', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      await expect(addBinding('svc', { to: 'audit' }, { projectRoot: tmpDir })).rejects.toThrow(refusal);
      expect(await treeOf(tmpDir)).toEqual(before);
    });

    it('names the databases to remove and where their modules go', async () => {
      await handEdit('audit', 'billing');

      await expect(addSchema('main', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(
        '.gco.spec.json declares Postgres databases "main", "audit" and "billing": a project has one Postgres ' +
          'database, as a hub tenant has one database. Remove "audit" and "billing" from "databases", and from ' +
          'every component\'s "databases", in .gco.spec.json: every command refuses this project until then. ' +
          'Then give each module of "audit" and "billing" a schema in "main" ' +
          '(create-gco-app add schema main <schema>) and move its migrations into ' +
          '"server/postgres/main/<schema>/migrations/", or move the component that needs it into a second app. ' +
          'Last, delete "server/postgres/audit/" and "server/postgres/billing/" and every generated file that ' +
          'names them: their compose services, ".github/workflows/postgres-audit-ci.yml" and ' +
          '".github/workflows/postgres-billing-ci.yml", their pnpm-workspace.yaml entries and their ' +
          'release-please packages.',
      );
    });

    it('refuses the second Postgres database before a wrong-type binding', async () => {
      await handEdit('audit');
      const spec = JSON.parse(await readText(specPath())) as {
        components: { name: string; databases?: string[] }[];
        databases: { type: string; name: string }[];
      };
      spec.databases.push({ type: 'd1', name: 'cache', path: 'edge/d1/cache', schemas: ['public'] } as never);
      spec.components.find((c) => c.name === 'svc')!.databases = ['main', 'cache'];
      await writeFile(specPath(), JSON.stringify(spec, null, 2) + '\n');

      const both = await addSchema('main', 'ledger', { projectRoot: tmpDir }).then(
        () => '',
        (err: Error) => err.message,
      );
      expect(both).toContain('.gco.spec.json declares Postgres databases "main" and "audit":');
      expect(both).toContain('Component "go/svc" binds "cache"');
      expect(both.indexOf('declares Postgres')).toBeLessThan(both.indexOf('binds "cache"'));

      spec.databases = spec.databases.filter((d) => d.name !== 'audit');
      await writeFile(specPath(), JSON.stringify(spec, null, 2) + '\n');
      await expect(addSchema('main', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(
        'Component "go/svc" binds "cache", and the manifest has no postgres database "cache" ("cache" is a d1 ' +
          'database).',
      );
    });
  });

  describe('a hand-edited manifest binding a name with no database of the component\'s type', () => {
    async function bindByHand(name: string, component: string): Promise<Record<string, string>> {
      const spec = JSON.parse(await readText(specPath())) as {
        components: { name: string; type: string; databases?: string[]; bindings?: unknown[] }[];
      };
      const target = spec.components.find((c) => c.name === component)!;
      if (target.type === 'worker') target.bindings = [{ kind: 'd1', to: name }];
      else target.databases = [name];
      await writeFile(specPath(), JSON.stringify(spec, null, 2) + '\n');
      return treeOf(tmpDir);
    }

    it('refuses a go service bound to a D1, before any write', async () => {
      await addDatabase('postgres', 'main', { projectRoot: tmpDir });
      await addComponent('go', 'svc', { projectRoot: tmpDir });
      await addDatabase('d1', 'notes', { projectRoot: tmpDir });
      const before = await bindByHand('notes', 'svc');
      const refusal =
        'Component "go/svc" binds "notes", and the manifest has no postgres database "notes" ("notes" is a d1 ' +
        'database). Remove "notes" from "svc"\'s "databases" in .gco.spec.json: every command refuses this project ' +
        'until then.';

      await expect(addDatabase('postgres', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      await expect(addSchema('main', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      await expect(addComponent('go', 'other', { projectRoot: tmpDir })).rejects.toThrow(refusal);
      expect(await treeOf(tmpDir)).toEqual(before);
    });

    it('refuses a worker bound to a Postgres database', async () => {
      await addDatabase('postgres', 'core', { projectRoot: tmpDir });
      await addDatabase('d1', 'main', { projectRoot: tmpDir });
      await addComponent('worker', 'api', { projectRoot: tmpDir });
      await bindByHand('core', 'api');

      await expect(addSchema('main', 'users', { projectRoot: tmpDir })).rejects.toThrow(
        'Component "worker/api" binds "core", and the manifest has no d1 database "core" ("core" is a postgres ' +
          'database).',
      );
    });

    it.each([
      ['website', 'web'],
      ['mobile', 'app'],
    ] as const)('refuses any binding on a %s, as add does', async (type, name) => {
      await addDatabase('d1', 'main', { projectRoot: tmpDir });
      await addComponent(type, name, { projectRoot: tmpDir });
      const before = await bindByHand('main', name);

      await expect(addSchema('main', 'users', { projectRoot: tmpDir })).rejects.toThrow(
        `Component "${type}/${name}" binds "main", and a ${type} binds no database ("main" is a d1 database). ` +
          `Remove "main" from "${name}"'s "databases" in .gco.spec.json: every command refuses this project ` +
          'until then.',
      );
      expect(await treeOf(tmpDir)).toEqual(before);
    });

    it('refuses a name no database holds', async () => {
      await addDatabase('postgres', 'main', { projectRoot: tmpDir });
      await addComponent('go', 'svc', { projectRoot: tmpDir });
      await bindByHand('gone', 'svc');

      await expect(addSchema('main', 'ledger', { projectRoot: tmpDir })).rejects.toThrow(
        'Component "go/svc" binds "gone", and the manifest has no postgres database "gone". Remove "gone" from',
      );
    });
  });

  describe('a D1 and a Postgres database that share a name', () => {
    async function createShared(): Promise<string> {
      const projectRoot = path.join(tmpDir, 'xdb');
      await createProject({
        projectName: 'xdb',
        org: 'test-org',
        domain: 'xdb.example.com',
        targetDir: projectRoot,
        components: { go: ['svc'] },
        databases: { d1: ['main'], postgres: ['main'] },
        install: false,
        git: false,
        seedWiki: false,
      });
      return projectRoot;
    }
    const specOf = async (projectRoot: string): Promise<{ databases: { type: string; schemas: string[] }[] }> =>
      JSON.parse(await readText(path.join(projectRoot, '.gco.spec.json'))) as {
        databases: { type: string; schemas: string[] }[];
      };

    it('add schema refuses the name without --type, before any write', async () => {
      const projectRoot = await createShared();
      const before = await treeOf(projectRoot);

      await expect(addSchema('main', 'ledger', { projectRoot })).rejects.toThrow(
        'Database name "main" is both a d1 and a postgres database: name one with --type d1 or --type postgres.',
      );
      expect(await treeOf(projectRoot)).toEqual(before);
    });

    it('add schema --type postgres adds the schema to the Postgres database alone', async () => {
      const projectRoot = await createShared();
      const wrangler = path.join(projectRoot, 'edge', 'd1', 'main', 'wrangler.toml');
      const wranglerBefore = await readText(wrangler);

      await addSchema('main', 'ledger', { projectRoot, type: 'postgres' });

      const spec = await specOf(projectRoot);
      expect(spec.databases.find((d) => d.type === 'postgres')?.schemas).toEqual(['main', 'ledger']);
      expect(spec.databases.find((d) => d.type === 'd1')?.schemas).toEqual(['public']);
      expect(existsSync(path.join(projectRoot, 'server', 'postgres', 'main', 'ledger', 'schema.sql'))).toBe(true);
      expect(existsSync(path.join(projectRoot, 'edge', 'd1', 'main', 'ledger'))).toBe(false);
      expect(await readText(wrangler)).toBe(wranglerBefore);
    });

    it('add schema --type d1 adds the schema to the D1 alone', async () => {
      const projectRoot = await createShared();

      await addSchema('main', 'ledger', { projectRoot, type: 'd1' });

      const spec = await specOf(projectRoot);
      expect(spec.databases.find((d) => d.type === 'd1')?.schemas).toEqual(['public', 'ledger']);
      expect(spec.databases.find((d) => d.type === 'postgres')?.schemas).toEqual(['main']);
      expect(existsSync(path.join(projectRoot, 'server', 'postgres', 'main', 'ledger'))).toBe(false);
    });

    it('add schema --type refuses a type the name does not have', async () => {
      await addDatabase('postgres', 'core', { projectRoot: tmpDir });

      await expect(addSchema('core', 'ledger', { projectRoot: tmpDir, type: 'd1' })).rejects.toThrow(
        'No d1 database "core" in the manifest: "core" is postgres.',
      );
    });

    it('a worker binds the D1 whose name a Postgres database shares', async () => {
      // The Postgres database comes first in the manifest, where a name-only lookup would find it.
      await addDatabase('postgres', 'main', { projectRoot: tmpDir });
      await addDatabase('d1', 'main', { projectRoot: tmpDir });
      const result = await addComponent('worker', 'api', { projectRoot: tmpDir });
      expect(result.component.bindings).toEqual([{ kind: 'd1', to: 'main' }]);

      const pkg = await readText(path.join(tmpDir, 'edge', 'workers', 'api', 'package.json'));
      // A bound D1 shares the dev persist directory; an unbound worker gets its own.
      expect(pkg).toContain('wrangler dev --persist-to ../../.wrangler"');
      expect(pkg).toContain('"@d1/main": "workspace:*"');
    });
  });

  it('binds a go service to the Postgres database that shares its name with a D1', async () => {
    const projectRoot = path.join(tmpDir, 'xdb');
    await createProject({
      projectName: 'xdb',
      org: 'test-org',
      domain: 'xdb.example.com',
      targetDir: projectRoot,
      components: { go: ['svc'] },
      databases: { d1: ['main'], postgres: ['main'] },
      install: false,
      git: false,
      seedWiki: false,
    });
    const makefile = await readText(path.join(projectRoot, 'server', 'svc', 'Makefile'));
    expect(makefile).toContain('DB_DIR := ../../server/postgres/main\n');
    const testutil = await readText(path.join(projectRoot, 'server', 'svc', 'pkg', 'testutil', 'db.go'));
    expect(testutil).toContain('const databasePackage = "../../server/postgres/main"');
    const sqlc = await readText(path.join(projectRoot, 'server', 'svc', 'sqlc.yaml'));
    expect(sqlc).toContain('schema: ../../server/postgres/main/main/schema.sql');

    // A second Postgres database cannot hide behind the D1's name, and the refusal's `add schema` names the type.
    const specBefore = await readText(path.join(projectRoot, '.gco.spec.json'));
    await expect(addDatabase('postgres', 'audit', { projectRoot })).rejects.toThrow(
      '(create-gco-app add schema main <schema> --type postgres)',
    );
    expect(await readText(path.join(projectRoot, '.gco.spec.json'))).toBe(specBefore);
  });

  it('does NOT implicit-bind when there are 2+ DBs of the matching type', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.component.bindings).toBeUndefined();

    // An ambiguous spec must report the unbound component.
    expect(result.ambiguouslyUnbound).not.toBeNull();
    expect(result.ambiguouslyUnbound?.component.name).toBe('api');
    expect(result.ambiguouslyUnbound?.dbType).toBe('d1');
    expect(result.ambiguouslyUnbound?.candidateDbNames).toEqual([
      'main',
      'audit',
    ]);
  });

  it('does NOT implicit-bind when there are zero DBs of the matching type', async () => {
    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });
    expect(result.component.bindings).toBeUndefined();

    // A stateless worker (no d1 at all) is NOT ambiguously unbound.
    expect(result.ambiguouslyUnbound).toBeNull();
  });

  it('website never gets a databases field', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    const result = await addComponent('website', 'main', { projectRoot: tmpDir });
    expect(result.component.databases).toBeUndefined();
  });

  it('honors explicit databases option', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'api', {
      projectRoot: tmpDir,
      databases: ['audit'],
    });

    expect(result.component.bindings).toEqual([{ kind: 'd1', to: 'audit' }]);
    expect(result.ambiguouslyUnbound).toBeNull();
  });

  it('rejects explicit databases for a website', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await expect(
      addComponent('website', 'main', {
        projectRoot: tmpDir,
        databases: ['main'],
      }),
    ).rejects.toThrow(/cannot bind databases/);
  });

  it('rejects unknown explicit database', async () => {
    await expect(
      addComponent('worker', 'api', {
        projectRoot: tmpDir,
        databases: ['nonexistent'],
      }),
    ).rejects.toThrow(/no such database/);
  });

  it('rejects cross-type explicit binding (worker→postgres)', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
    await expect(
      addComponent('worker', 'api', {
        projectRoot: tmpDir,
        databases: ['core'],
      }),
    ).rejects.toThrow(/can only bind databases of type "d1"/);
  });
});

describe('addBinding — post-scaffold worker↔D1 binding', () => {
  it('binds a worker to a D1 when there are multiple D1s (ambiguous-create case)', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    let spec = (await readJson(path.join(tmpDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown[] }[];
    };
    expect(spec.components[0]!.bindings).toBeUndefined();

    const result = await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });
    expect(result.component.bindings).toEqual([{ kind: 'd1', to: 'audit' }]);
    expect(result.db?.name).toBe('audit');
    expect(result.bound).toBe('d1/audit');

    spec = (await readJson(path.join(tmpDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown[] }[];
    };
    expect(spec.components[0]!.bindings).toEqual([{ kind: 'd1', to: 'audit' }]);

    const compose = parseYaml(await readFile(path.join(tmpDir, 'compose.yaml'), 'utf8')) as Record<string, unknown>;
    const services = compose['services'] as Record<string, Record<string, unknown>>;
    expect(services['worker-api']!['volumes']).toEqual(['wrangler-state-api:/app/edge/.wrangler']);
    expect(services['worker-d1-migrate-api-audit']).toBeDefined();
    expect(services['worker-api']!['depends_on']).toEqual({
      'worker-d1-ready-api': { condition: 'service_completed_successfully' },
    });
  });

  it('appends an additional binding to an already-bound worker', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await addComponent('worker', 'api', {
      projectRoot: tmpDir,
      databases: ['main'],
    });

    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    const spec = (await readJson(path.join(tmpDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown[] }[];
    };
    expect(spec.components[0]!.bindings).toEqual([{ kind: 'd1', to: 'main' }, { kind: 'd1', to: 'audit' }]);

    const compose = parseYaml(await readFile(path.join(tmpDir, 'compose.yaml'), 'utf8')) as Record<string, unknown>;
    const services = compose['services'] as Record<string, Record<string, unknown>>;
    expect(services['worker-d1-migrate-api-audit']!['depends_on']).toEqual({
      'worker-d1-migrate-api-main': { condition: 'service_completed_successfully' },
    });
    expect(services['worker-d1-ready-api']!['depends_on']).toEqual({
      'worker-d1-migrate-api-main': { condition: 'service_completed_successfully' },
      'worker-d1-migrate-api-audit': { condition: 'service_completed_successfully' },
    });
  });

  it('isolates two D1-bound workers into distinct migration chains and state volumes', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addComponent('worker', 'edge', { projectRoot: tmpDir });
    await addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir });
    await addBinding('edge', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    const compose = parseYaml(
      await readFile(path.join(tmpDir, 'compose.yaml'), 'utf8'),
    ) as Record<string, unknown>;
    const services = compose['services'] as Record<string, Record<string, unknown>>;

    expect(services['worker-api']!['volumes']).toEqual([
      'wrangler-state-api:/app/edge/.wrangler',
    ]);
    expect(services['worker-edge']!['volumes']).toEqual([
      'wrangler-state-edge:/app/edge/.wrangler',
    ]);
    expect(services['worker-d1-migrate-api-main']!['volumes']).toEqual([
      'wrangler-state-api:/app/edge/.wrangler',
    ]);
    expect(services['worker-d1-migrate-edge-audit']!['volumes']).toEqual([
      'wrangler-state-edge:/app/edge/.wrangler',
    ]);
    expect(services['worker-api']!['depends_on']).toEqual({
      'worker-d1-ready-api': { condition: 'service_completed_successfully' },
    });
    expect(services['worker-edge']!['depends_on']).toEqual({
      'worker-d1-ready-edge': { condition: 'service_completed_successfully' },
    });
    expect(services['worker-d1-migrate-api-main']!['depends_on']).toBeUndefined();
    expect(services['worker-d1-migrate-edge-audit']!['depends_on']).toBeUndefined();
    expect(services['worker-d1-migrate-api-audit']).toBeUndefined();
    expect(services['worker-d1-migrate-edge-main']).toBeUndefined();
  });

  it('re-renders wrangler.toml to include the new D1 binding', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    // Ambiguous (2 D1s, no explicit) → no implicit binding, no binding block.
    let wrangler = await readText(
      path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml'),
    );
    expect(wrangler).not.toContain('binding = "DB_MAIN"');
    expect(wrangler).not.toContain('binding = "DB_AUDIT"');

    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    wrangler = await readText(
      path.join(tmpDir, 'edge', 'workers', 'api', 'wrangler.toml'),
    );
    expect(wrangler).toContain('binding = "DB_AUDIT"');
    expect(wrangler).toContain('audit-db');
  });

  it('rejects re-binding the same DB twice', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    await expect(
      addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(/already bound/);
  });

  it('rejects binding for a website component', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('website', 'main', { projectRoot: tmpDir });

    await expect(
      addBinding('main', { to: 'main' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(/cannot bind databases/);
  });

  it('rejects cross-type binding (worker→postgres)', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    await expect(
      addBinding('api', { kind: 'd1', to: 'core' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(/can only bind databases of type "d1"/);
  });

  it('rejects binding when component does not exist', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });

    await expect(
      addBinding('ghost', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(/Component "ghost" not found/);
  });

  it('rejects binding when DB does not exist', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    await expect(
      addBinding('api', { kind: 'd1', to: 'ghost' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(/Database "ghost" not found/);
  });

  /** The project's tree, less the files `add binding` may write for worker `api`. */
  function outsideBindingFiles(tree: Record<string, string>): Record<string, string> {
    const written = new Set([
      '.gco.spec.json',
      'compose.yaml',
      'edge/workers/api/src/worker.generated.ts',
      'edge/workers/api/wrangler.toml',
      'edge/workers/api/package.json',
      'compose.yaml',
    ]);
    return Object.fromEntries(
      Object.entries(tree).filter(([file]) => !written.has(file) && !file.startsWith('.github/workflows/')),
    );
  }

  const apiFile = (rel: string): string => path.join(tmpDir, 'edge', 'workers', 'api', rel);

  it('add binding changes only the generated file, the region, the by-key entries and the workflows', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    const after = await treeOf(tmpDir);
    expect(outsideBindingFiles(after)).toEqual(outsideBindingFiles(before));
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    expect(after['edge/workers/api/src/worker.generated.ts']).toContain(
      "{ name: 'DB_AUDIT', kind: 'd1', to: 'audit', package: '@d1/audit', migrationsTable: '__d1_migrations' },",
    );
    const pkg = JSON.parse(after['edge/workers/api/package.json']!) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies['@d1/audit']).toBe('workspace:*');
    expect(pkg.devDependencies['@d1/main']).toBe('workspace:*');
  });

  it("add binding keeps a product's routes, comments, hand-added wrangler blocks and hand-filled ids", async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });

    const wrangler = await readText(apiFile('wrangler.toml'));
    const filled = wrangler
      .replace('database_id = "placeholder-replace-with-main-actual-id"', 'database_id = "local-main-id"')
      .replace('database_id = "placeholder-replace-with-staging-id"', 'database_id = "staging-main-id"')
      .replace('database_id = "placeholder-replace-with-production-id"', 'database_id = "production-main-id"')
      .replace('# --- Bindings ---', '# A product comment.\n[[kv_namespaces]]\nbinding = "CACHE"\nid = "cache-id"\n\n# --- Bindings ---');
    await writeFile(apiFile('wrangler.toml'), filled, 'utf-8');
    const index = (await readText(apiFile('src/index.ts'))) + '\n// A product route lives here.\n';
    await writeFile(apiFile('src/index.ts'), index, 'utf-8');

    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    const after = await readText(apiFile('wrangler.toml'));
    expect(after.slice(0, after.indexOf('# BEGIN generated: bindings'))).toBe(
      filled.slice(0, filled.indexOf('# BEGIN generated: bindings')),
    );
    for (const id of ['local-main-id', 'staging-main-id', 'production-main-id']) {
      expect(after.split(`database_id = "${id}"`)).toHaveLength(2);
    }
    const parsed = parseToml(after) as {
      d1_databases: { binding: string; database_id: string }[];
      env: Record<string, { d1_databases: { binding: string; database_id: string }[] }>;
    };
    expect(parsed.d1_databases.map((d) => [d.binding, d.database_id])).toEqual([
      ['DB_MAIN', 'local-main-id'],
      ['DB_AUDIT', 'placeholder-replace-with-audit-actual-id'],
    ]);
    expect(parsed.env['staging']!.d1_databases.map((d) => [d.binding, d.database_id])).toEqual([
      ['DB_MAIN', 'staging-main-id'],
      ['DB_AUDIT', 'placeholder-replace-with-staging-id'],
    ]);
    expect(parsed.env['production']!.d1_databases.map((d) => [d.binding, d.database_id])).toEqual([
      ['DB_MAIN', 'production-main-id'],
      ['DB_AUDIT', 'placeholder-replace-with-production-id'],
    ]);
    expect(await readText(apiFile('src/index.ts'))).toBe(index);
  });

  it('add binding refuses the two-argument form for a worker, naming the fix, and writes nothing', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { to: 'audit' }, { projectRoot: tmpDir })).rejects.toThrow(
      'create-gco-app add binding api d1 audit',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('add binding refuses a kind this version does not know, naming the kinds it takes, and writes nothing', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'kv', to: 'main' }, { projectRoot: tmpDir })).rejects.toThrow(
      /^A worker binds a d1, a durable-object or a worker, not a kv\.$/,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('add binding with a kind and no target prints the usage line, not a command that binds the kind as a name', async () => {
    await addDatabase('d1', 'd1', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { to: 'd1' }, { projectRoot: tmpDir })).rejects.toThrow(
      /^add binding api d1 names no target\. Usage: add binding <worker> d1 <dbName> \| add binding <worker> durable-object <host> <Class> \| /,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it.each([
    ['missing', (text: string) => text.slice(0, text.indexOf('# BEGIN generated: bindings'))],
    ['unclosed', (text: string) => text.replace('# END generated: bindings\n', '')],
  ])('add binding refuses a %s region marker, naming the file, and writes nothing', async (_label, edit) => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await writeFile(apiFile('wrangler.toml'), edit(await readText(apiFile('wrangler.toml'))), 'utf-8');
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir })).rejects.toThrow(
      'edge/workers/api/wrangler.toml',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it("add binding refuses an unmarked workflow file under a generated name, and leaves a product's own", async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const workflows = path.join(tmpDir, '.github', 'workflows');
    // Shaped like a product that keeps its own staging deploy under the generated name.
    const ownDeploy =
      'name: Deploy staging\non:\n  workflow_dispatch: {}\npermissions:\n  contents: read\n' +
      'jobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ./deploy.sh staging\n';
    const nightly = 'name: Nightly\non:\n  schedule: [{ cron: "0 3 * * *" }]\n';
    await writeFile(path.join(workflows, 'deploy-staging.yml'), ownDeploy, 'utf-8');
    await writeFile(path.join(workflows, 'product-nightly.yml'), nightly, 'utf-8');
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir })).rejects.toThrow(
      '.github/workflows/deploy-staging.yml',
    );
    expect(await treeOf(tmpDir)).toEqual(before);

    await rm(path.join(workflows, 'deploy-staging.yml'));
    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });
    expect(await readText(path.join(workflows, 'product-nightly.yml'))).toBe(nightly);
    // The missing generated file is written again.
    expect((await readText(path.join(workflows, 'deploy-staging.yml'))).split('\n')[0]).toBe(
      '# generated by create-gco-app add — never hand-edit',
    );
  });

  it("add binding keeps a product job after release.yml's generated part that needs a generated job", async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    const release = path.join(tmpDir, '.github', 'workflows', 'release.yml');
    const productJob =
      '\n  notify:\n    needs: [release]\n    permissions:\n      contents: read\n' +
      "    runs-on: ubuntu-latest\n    steps:\n      - run: echo released\n";
    await writeFile(release, (await readText(release)) + productJob, 'utf-8');

    await addBinding('api', { kind: 'd1', to: 'audit' }, { projectRoot: tmpDir });

    const after = await readText(release);
    expect(after.slice(after.indexOf(RELEASE_END_MARK))).toBe(`${RELEASE_END_MARK}\n${productJob}`);
    const jobs = (parseYaml(after) as { jobs: Record<string, { needs?: string[] }> }).jobs;
    expect(jobs['notify']!.needs).toEqual(['release']);
    expect(jobs['release']).toBeDefined();
  });

  it('add schema changes no worker file', async () => {
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const worker = path.join(tmpDir, 'edge', 'workers', 'api');
    const before = await treeOf(worker);

    await addSchema('main', 'billing', { projectRoot: tmpDir });

    expect(await treeOf(worker)).toEqual(before);
    expect(existsSync(path.join(tmpDir, 'edge', 'd1', 'main', 'billing', 'migrations'))).toBe(true);
  });
});

// ──────────────────────────────────────────────────────────────
// 3. add go payments
// ──────────────────────────────────────────────────────────────

describe('addBinding — cross-script bindings', () => {
  interface Toml {
    durable_objects?: { bindings: { name: string; class_name: string; script_name: string }[] };
    services?: { binding: string; service: string }[];
    env: Record<
      string,
      {
        durable_objects?: { bindings: { name: string; class_name: string; script_name: string }[] };
        services?: { binding: string; service: string }[];
      }
    >;
  }
  const apiFile = (rel: string): string => path.join(tmpDir, 'edge', 'workers', 'api', rel);
  const tomlOf = async (worker: string): Promise<Toml> =>
    parseToml(await readText(path.join(tmpDir, 'edge', 'workers', worker, 'wrangler.toml'))) as unknown as Toml;
  const apiToml = (): Promise<Toml> => tomlOf('api');

  /** The project's tree, less the files `add binding` may write for worker `api`. */
  function outsideBindingFiles(tree: Record<string, string>): Record<string, string> {
    const written = new Set([
      '.gco.spec.json',
      'edge/workers/api/src/worker.generated.ts',
      'edge/workers/api/wrangler.toml',
      'edge/workers/api/package.json',
      'compose.yaml',
    ]);
    return Object.fromEntries(
      Object.entries(tree).filter(([file]) => !written.has(file) && !file.startsWith('.github/workflows/')),
    );
  }

  async function hostAndWorker(): Promise<void> {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
  }

  it('binds a class on a host: only the generated file, the region, the package, compose and the workflows change', async () => {
    await hostAndWorker();
    const before = await treeOf(tmpDir);

    const result = await addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir });

    expect(result.bound).toBe('durable-object/tenant Tenant');
    expect(result.component.bindings).toEqual([{ kind: 'durable-object', to: 'tenant', class: 'Tenant' }]);
    const after = await treeOf(tmpDir);
    expect(outsideBindingFiles(after)).toEqual(outsideBindingFiles(before));
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    // The caller's compose service runs the host in its container: the host's config and a watch on its src.
    const compose = parseYaml(after['compose.yaml']!) as {
      services: Record<string, { command?: string[]; develop: { watch: { path: string }[] } }>;
    };
    const beforeCompose = parseYaml(before['compose.yaml']!) as typeof compose;
    expect(compose.services['worker-api']!.command?.slice(-4)).toEqual(['-c', 'wrangler.toml', '-c', '../tenant/wrangler.toml']);
    expect(compose.services['worker-api']!.develop.watch.map((w) => w.path)).toContain('./edge/workers/tenant/src');
    expect(beforeCompose.services['worker-api']!.command).toBeUndefined();
    const others = (services: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(Object.entries(services).filter(([name]) => name !== 'worker-api'));
    expect(others(compose.services)).toEqual(others(beforeCompose.services));
    // A change under the host runs the caller's CI, from the binding on.
    const ciPaths = (tree: Record<string, string>): string[] =>
      (parseYaml(tree['.github/workflows/worker-api-ci.yml']!) as { on: { pull_request: { paths: string[] } } }).on.pull_request.paths;
    expect(ciPaths(before)).not.toContain('edge/workers/tenant/**');
    expect(ciPaths(after)).toContain('edge/workers/tenant/**');

    const generated = after['edge/workers/api/src/worker.generated.ts']!;
    expect(generated).toContain("import type { Tenant } from '@worker/tenant';");
    expect(generated).toContain(
      "{ name: 'TENANT', kind: 'durable-object', to: 'tenant', class: 'Tenant', package: '@worker/tenant' },",
    );
    expect(generated).toContain('readonly TENANT: Tenant;');
    const pkg = JSON.parse(after['edge/workers/api/package.json']!) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies['@worker/tenant']).toBe('workspace:*');
    // A caller bound to a class alone queries no D1, so it takes no drizzle-orm.
    expect(pkg.devDependencies['drizzle-orm']).toBeUndefined();
  });

  it("names the host's script in every environment", async () => {
    await hostAndWorker();
    await addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir });

    const toml = await apiToml();
    const prefix = toml.durable_objects!.bindings[0]!.script_name.replace(/-tenant$/, '');
    expect(toml.durable_objects!.bindings).toEqual([
      { name: 'TENANT', class_name: 'Tenant', script_name: `${prefix}-tenant` },
    ]);
    expect(toml.env['staging']!.durable_objects!.bindings).toEqual([
      { name: 'TENANT', class_name: 'Tenant', script_name: `${prefix}-tenant-staging` },
    ]);
    expect(toml.env['production']!.durable_objects!.bindings).toEqual([
      { name: 'TENANT', class_name: 'Tenant', script_name: `${prefix}-tenant-production` },
    ]);
    const host = parseToml(await readText(path.join(tmpDir, 'edge', 'workers', 'tenant', 'wrangler.toml'))) as {
      name: string;
      env: Record<string, { name: string }>;
    };
    expect([host.name, host.env['staging']!.name, host.env['production']!.name]).toEqual([
      `${prefix}-tenant`,
      `${prefix}-tenant-staging`,
      `${prefix}-tenant-production`,
    ]);
  });

  it('binds another HTTP worker as a service in every environment', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addComponent('worker', 'gateway', { projectRoot: tmpDir });
    // The product's own entry on the caller's service, which a re-emitted service would drop.
    const composePath = path.join(tmpDir, 'compose.yaml');
    const edited = parseYaml(await readText(composePath)) as { services: Record<string, Record<string, unknown>> };
    edited.services['worker-gateway']!['environment'] = { GATEWAY_MODE: 'edited' };
    await writeFile(composePath, stringifyYaml(edited));
    const before = await treeOf(tmpDir);

    const result = await addBinding('gateway', { kind: 'worker', to: 'api' }, { projectRoot: tmpDir });

    expect(result.bound).toBe('worker/api');
    // A service binding runs nothing in the caller's container, so its compose service stays as the product left it.
    expect((await treeOf(tmpDir))['compose.yaml']).toBe(before['compose.yaml']);
    const toml = await tomlOf('gateway');
    const prefix = toml.services![0]!.service.replace(/-api$/, '');
    expect(toml.services).toEqual([{ binding: 'API', service: `${prefix}-api` }]);
    expect(toml.env['staging']!.services).toEqual([{ binding: 'API', service: `${prefix}-api-staging` }]);
    expect(toml.env['production']!.services).toEqual([{ binding: 'API', service: `${prefix}-api-production` }]);
    expect(await readText(path.join(tmpDir, 'edge', 'workers', 'gateway', 'src', 'worker.generated.ts'))).toContain(
      "{ name: 'API', kind: 'worker', to: 'api' },",
    );
  });

  it('a D1 bound after a Durable Object keeps the Durable Object binding', async () => {
    await hostAndWorker();
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir });
    await addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir });

    const spec = (await readJson(path.join(tmpDir, '.gco.spec.json'))) as {
      components: { name: string; bindings?: unknown[] }[];
    };
    expect(spec.components.find((c) => c.name === 'api')!.bindings).toEqual([
      { kind: 'durable-object', to: 'tenant', class: 'Tenant' },
      { kind: 'd1', to: 'main' },
    ]);
    const toml = await apiToml();
    expect(toml.durable_objects!.bindings.map((b) => b.name)).toEqual(['TENANT']);
    const generated = await readText(apiFile('src/worker.generated.ts'));
    expect(generated).toContain("kind: 'durable-object'");
    expect(generated).toContain("name: 'DB_MAIN'");
    const pkg = (await readJson(apiFile('package.json'))) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies['drizzle-orm']).toBe('catalog:');
  });

  it.each([
    ['a missing host', { kind: 'durable-object', to: 'ghost', class: 'Ghost' }, 'names host "ghost", which the manifest does not have'],
    ['a class the host does not hold', { kind: 'durable-object', to: 'tenant', class: 'Other' }, 'names class "Other", which host "tenant" does not hold'],
    ['an HTTP worker as a host', { kind: 'durable-object', to: 'web', class: 'Web' }, 'names "web", which is not a host of Durable Object classes'],
    ['a host as a service', { kind: 'worker', to: 'tenant' }, 'names "tenant", a host: bind its class with kind "durable-object" instead'],
    ['a missing worker', { kind: 'worker', to: 'ghost' }, 'names worker "ghost", which the manifest does not have'],
    ['itself', { kind: 'worker', to: 'api' }, 'binds itself'],
  ])('refuses %s and writes nothing', async (_label, target, message) => {
    await hostAndWorker();
    await addComponent('worker', 'web', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', target, { projectRoot: tmpDir })).rejects.toThrow(message);
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it("refuses a caller whose Dockerfile predates the edge/ copy, naming the upgrade note, and writes nothing", async () => {
    await hostAndWorker();
    // The dev stage of a worker made before the caller ran its hosts: its own directory alone.
    const dockerfile = apiFile('Dockerfile');
    const current = await readText(dockerfile);
    expect(current).toMatch(/^COPY --chown=node:node edge\/ \.\/edge\/$/m);
    await writeFile(
      dockerfile,
      current.replace(/^COPY --chown=node:node edge\/ \.\/edge\/$/m, 'COPY edge/workers/api/ ./edge/workers/api/'),
    );
    const before = await treeOf(tmpDir);

    const refusal = addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir });

    await expect(refusal).rejects.toThrow("edge/workers/api/Dockerfile does not copy edge/");
    await expect(
      addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir }),
    ).rejects.toThrow(`${UPGRADE_HOWTO_URL}#a-worker-that-binds-a-hosts-class-copies-edge`);
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it("refuses a caller that copies edge/ but installs its own package.json alone, and writes nothing", async () => {
    await hostAndWorker();
    // Half an upgrade: the dev stage copies edge/, but the install never sees the host's package.json.
    const dockerfile = apiFile('Dockerfile');
    const current = await readText(dockerfile);
    expect(current).toMatch(/^COPY --parents edge\/workers\/\*\/package\.json \.\/$/m);
    await writeFile(
      dockerfile,
      current.replace(
        /^COPY --parents edge\/workers\/\*\/package\.json \.\/$/m,
        'COPY edge/workers/api/package.json ./edge/workers/api/',
      ),
    );
    const before = await treeOf(tmpDir);

    await expect(
      addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir }),
    ).rejects.toThrow('edge/workers/api/Dockerfile does not copy edge/workers/*/package.json');
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it("refuses a host as the caller of another host's class and writes nothing", async () => {
    await addDurableObject('tenant', { projectRoot: tmpDir });
    await addDurableObject('ledger', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(
      addBinding('tenant', { kind: 'durable-object', to: 'ledger', class: 'Ledger' }, { projectRoot: tmpDir }),
    ).rejects.toThrow('the binding is on a host: hosts deploy side by side');
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('refuses a durable-object binding with no class, naming the command, and writes nothing', async () => {
    await hostAndWorker();
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'durable-object', to: 'tenant' }, { projectRoot: tmpDir })).rejects.toThrow(
      'add binding api durable-object tenant <Class>',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('refuses a kind on a Go service and writes nothing', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
    await addComponent('go', 'payments', { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(addBinding('payments', { kind: 'worker', to: 'api' }, { projectRoot: tmpDir })).rejects.toThrow();
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('refuses the same binding twice and writes nothing the second time', async () => {
    await hostAndWorker();
    await addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir });
    const before = await treeOf(tmpDir);

    await expect(
      addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir }),
    ).rejects.toThrow('is already bound to durable-object/tenant Tenant');
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

describe('addComponent — a spec `gco-i18n sync` cannot read', () => {
  async function writeSpec(i18n: object | undefined): Promise<void> {
    // `undefined` drops the key: JSON has no such value.
    await writeFile(
      path.join(tmpDir, '.gco.spec.json'),
      JSON.stringify({ ...FIXTURE_SPEC, i18n }, null, 2),
      'utf-8',
    );
  }

  it.each(['website', 'worker', 'mobile'] as const)(
    'refuses a %s on a spec of the old `locales` shape, and writes nothing',
    async (type) => {
      await writeSpec({ defaultLocale: 'en', locales: ['en', 'de'] });
      const before = await treeOf(tmpDir);
      expect(Object.keys(before)).toContain('.gco.spec.json');

      await expect(addComponent(type, 'main', { projectRoot: tmpDir })).rejects.toThrow(
        `${path.join(tmpDir, '.gco.spec.json')} has an \`i18n\` block of the \`locales\` shape; ` +
          'the website, Worker and mobile templates need the `maxTier` shape',
      );
      expect(await treeOf(tmpDir)).toEqual(before);
    },
  );

  it('refuses a localized component on a spec with no `i18n` block, and writes nothing', async () => {
    await writeSpec(undefined);
    const before = await treeOf(tmpDir);

    await expect(addComponent('website', 'main', { projectRoot: tmpDir })).rejects.toThrow(
      `${path.join(tmpDir, '.gco.spec.json')} has no \`i18n\` block; ` +
        'the website, Worker and mobile templates need the `maxTier` shape',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

describe('add go payments', () => {
  it('creates server/payments/ directory', async () => {
    const result = await addComponent('go', 'payments', { projectRoot: tmpDir });

    expect(result.component).toEqual({
      type: 'go',
      name: 'payments',
      path: 'server/payments',
    });

    const componentDir = path.join(tmpDir, 'server', 'payments');
    expect(await fileExists(componentDir)).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Dockerfile'))).toBe(true);
    expect(await fileExists(path.join(componentDir, 'Makefile'))).toBe(true);
  });

  it('does NOT add a pnpm-workspace entry (backend is Go)', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');

    if (await fileExists(wsPath)) {
      const content = await readText(wsPath);
      expect(content).not.toContain('backend');
    }
    // else: workspace file not created at all — also fine
  });

  it('updates compose.yaml with backend service (stateless without postgres binding)', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    expect(await fileExists(composePath)).toBe(true);

    const content = await readText(composePath);
    expect(content).toContain('go-payments');
    // Theme E: stateless go is first-class — no postgres without a binding.
    expect(content).not.toContain('postgres-');
    expect(content).not.toContain('PRIMARY_DB_URL');
    expect(content).not.toContain('SECRETS_DIR');
  });

  it('updates compose.yaml with backend service + per-DB postgres when bound', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    const content = await readText(composePath);
    expect(content).toContain('go-payments');
    expect(content).toContain('postgres-core');
    expect(content).toContain('/run/dev-secrets/PRIMARY_DB_URL');
    expect(content).toContain('core_dev');
    expect(content).not.toMatch(/DB_(PRIMARY|REPLICA)_URL/);
  });

  it('binding postgres later hands the service PRIMARY_DB_URL as a file', async () => {
    // Added before the database, the service is stateless until bound.
    await addComponent('go', 'payments', { projectRoot: tmpDir });
    await addDatabase('postgres', 'audit', { projectRoot: tmpDir });

    const before = parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as Record<string, unknown>;
    expect((before['services'] as Record<string, Record<string, unknown>>)['go-payments']!['configs']).toBeUndefined();
    // Only the migration jobs' URLs: no service has a PRIMARY_DB_URL yet.
    expect(Object.keys(before['configs'] as Record<string, unknown>).sort()).toEqual([
      'postgres-migrate-audit-migration-db-url',
    ]);

    await addBinding('payments', { to: 'audit' }, { projectRoot: tmpDir });

    const compose = parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as Record<string, unknown>;
    const go = (compose['services'] as Record<string, Record<string, unknown>>)['go-payments']!;
    expect(go['environment']).toEqual({ SECRETS_DIR: '/run/dev-secrets' });
    expect(go['configs']).toEqual([
      { source: 'go-payments-primary-db-url', target: '/run/dev-secrets/PRIMARY_DB_URL' },
    ]);
    expect(go['depends_on']).toEqual({ 'migrate-ready': { condition: 'service_completed_successfully' } });
    const configs = compose['configs'] as Record<string, { content: string }>;
    expect(configs['go-payments-primary-db-url']?.content).toContain('postgres-audit:5432/audit_dev');

    // The re-rendered config now requires the secret.
    const config = await readText(path.join(tmpDir, 'server', 'payments', 'pkg', 'config', 'config.go'));
    expect(config).toContain('PrimaryDBURL = "PRIMARY_DB_URL"');
  });

  it('updates release-please with go type', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const config = await readJson(
      path.join(tmpDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, unknown>;

    expect(packages['server/payments']).toBeDefined();
    expect(
      (packages['server/payments'] as Record<string, string>)['release-type'],
    ).toBe('go');
    expect(
      (packages['server/payments'] as Record<string, string>)['component'],
    ).toBe('go-payments');
  });

  it('prefixes each release-please component with its type', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addComponent('go', 'server', { projectRoot: tmpDir });

    const config = await readJson(
      path.join(tmpDir, '.github', 'release-please-config.json'),
    ) as Record<string, unknown>;
    const packages = config['packages'] as Record<string, Record<string, string>>;

    expect(packages['edge/workers/api']!['component']).toBe('worker-api');
    expect(packages['server/server']!['component']).toBe('go-server');
  });

  it('does NOT add per-commit lefthook hooks for go, but adds a make-quality pre-push hook', async () => {
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const lefthookPath = path.join(tmpDir, 'lefthook.yml');
    expect(await fileExists(lefthookPath)).toBe(true);

    const content = await readText(lefthookPath);
    // Go has no per-commit hooks
    expect(content).not.toContain('payments-format');
    expect(content).not.toContain('payments-lint-code');

    // Go gets a pre-push `make quality` hook, glob-gated to its own .go files
    const doc = parseYaml(content) as LefthookDoc;
    expect(doc['pre-push'].commands['payments-quality']).toEqual({
      root: 'server/payments',
      glob: 'server/payments/*.go',
      run: 'make quality',
    });
  });

  it('adds CI workflow for backend', async () => {
    const result = await addComponent('go', 'payments', { projectRoot: tmpDir });

    expect(result.workflowFiles.length).toBeGreaterThan(0);
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'go-payments-ci.yml'),
    );
    expect(result.workflowFiles).toContain(
      path.join('.github', 'workflows', 'go-deploy.yml'),
    );

    for (const wf of result.workflowFiles) {
      expect(await fileExists(path.join(tmpDir, wf))).toBe(true);
    }
  });

  it('patches root package.json with openapi scripts + toolkit devDep on first go add', async () => {
    // Symmetric with the worker case — `pnpm openapi:codegen:check` is
    // referenced by the openapi-codegen-check lefthook hook installed on
    // the first worker/go.
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const pkg = (await readJson(path.join(tmpDir, 'package.json'))) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(pkg.scripts?.['openapi:codegen']).toBe('pnpm exec openapi-codegen');
    expect(pkg.scripts?.['openapi:codegen:check']).toBe(
      'pnpm exec openapi-codegen --check',
    );
    expect(pkg.scripts?.['openapi:manifest:check']).toBe(
      'pnpm exec openapi-manifest-check',
    );
    expect(pkg.devDependencies?.['@galanov-and-co/openapi-toolkit']).toBe(
      'catalog:',
    );
    expect(pkg.devDependencies?.['orval']).toBe('catalog:');
  });

  it('updateRootPackageJson is idempotent across multiple worker/go adds', async () => {
    // First worker installs the entries; second worker + first go must
    // NOT double-write them or corrupt the JSON.
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const pkgAfterFirst = await readText(path.join(tmpDir, 'package.json'));

    await addComponent('worker', 'notifications', { projectRoot: tmpDir });
    await addComponent('go', 'payments', { projectRoot: tmpDir });

    const pkg = (await readJson(path.join(tmpDir, 'package.json'))) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    // Each gated key appears exactly once.
    const scriptKeys = Object.keys(pkg.scripts).filter((k) =>
      k.startsWith('openapi:'),
    );
    expect(scriptKeys.sort()).toEqual([
      'openapi:codegen',
      'openapi:codegen:check',
      'openapi:manifest:check',
    ]);
    expect(pkg.devDependencies['@galanov-and-co/openapi-toolkit']).toBe(
      'catalog:',
    );
    expect(pkg.devDependencies['orval']).toBe('catalog:');

    // After the first patch, the scripts must already be in place — the
    // file content can only grow (no key deletion) on subsequent adds.
    expect(pkgAfterFirst).toContain('"openapi:codegen":');
  });
});

// ──────────────────────────────────────────────────────────────
// 4. addDatabase d1 analytics
// ──────────────────────────────────────────────────────────────

describe('addDatabase d1 analytics', () => {
  it('creates edge/d1/analytics/ directory with DB-level files', async () => {
    const result = await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    expect(result.db).toEqual({
      type: 'd1',
      name: 'analytics',
      path: 'edge/d1/analytics',
      schemas: ['public'],
      migrationsTable: '__d1_migrations',
    });

    const dbDir = path.join(tmpDir, 'edge', 'd1', 'analytics');
    expect(await fileExists(dbDir)).toBe(true);
    expect(await fileExists(path.join(dbDir, 'package.json'))).toBe(true);
    expect(await fileExists(path.join(dbDir, 'wrangler.toml'))).toBe(true);
    expect(await fileExists(path.join(dbDir, 'migrate.ts'))).toBe(false);
    expect(await fileExists(path.join(dbDir, 'Dockerfile'))).toBe(true);
  });

  it('scaffolds initial public schema directory with compliance markers', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    const schemaDir = path.join(tmpDir, 'edge', 'd1', 'analytics', 'public');
    expect(await fileExists(schemaDir)).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'schema.ts'))).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'drizzle.config.ts'))).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'migrations'))).toBe(true);
  });

  it('wrangler.toml has DB_PUBLIC binding with correct migrations_dir', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    const wranglerPath = path.join(tmpDir, 'edge', 'd1', 'analytics', 'wrangler.toml');
    const content = await readText(wranglerPath);
    expect(content).toContain('DB_PUBLIC');
    expect(content).toContain('./public/migrations');
    expect(content).toContain('analytics-db');
    // A Postgres database may share the name later, so the hint always names the type.
    expect(content).toContain('# Run `create-gco-app add schema analytics <name> --type d1` to add a schema.');
  });

  it('updates pnpm-workspace.yaml with the D1 database path', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    const content = await readText(path.join(tmpDir, 'pnpm-workspace.yaml'));
    expect(content).toContain('edge/d1/analytics');
    expect(content).not.toContain('edge/d1/*');
  });

  it('appends database to manifest databases list', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const databases = spec['databases'] as Record<string, unknown>[];

    expect(databases).toHaveLength(1);
    expect(databases[0]).toEqual({
      type: 'd1',
      name: 'analytics',
      path: 'edge/d1/analytics',
      schemas: ['public'],
      migrationsTable: '__d1_migrations',
    });
    // components list unchanged
    expect((spec['components'] as unknown[]).length).toBe(0);
  });

  it('an unbound d1 emits no compose service; binding a worker creates its chain', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    const composePath = path.join(tmpDir, 'compose.yaml');
    expect(await fileExists(composePath)).toBe(true);

    // Nothing reads a D1 except the worker that binds it, so an unbound D1
    // gets no migration container and no `d1-migrate-<db>` service at all.
    const before = await readText(composePath);
    expect(before).not.toContain('d1-migrate-analytics');
    expect(before).not.toContain('edge/d1/analytics/Dockerfile');

    // Adding a worker with exactly one D1 present binds it implicitly — and
    // THAT is what emits the migration chain, against the worker's own volume.
    await addComponent('worker', 'api', { projectRoot: tmpDir });

    const after = await readText(composePath);
    expect(after).toContain('worker-d1-migrate-api-analytics');
    expect(after).toContain('edge/d1/analytics/Dockerfile');
  });

  it('throws when adding the same d1 database twice', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });

    await expect(
      addDatabase('d1', 'analytics', { projectRoot: tmpDir }),
    ).rejects.toThrow(/already exists/);
  });
});

/** A D1 block of a `wrangler.toml`, read for its journal table. */
interface D1Block {
  binding: string;
  migrations_table?: string;
}

/** Each D1 block of a parsed `wrangler.toml`, the top level's and each `[env.<name>]`'s, by where it sits. */
function d1BlocksOf(toml: string): (D1Block & { where: string })[] {
  type Block = D1Block;
  const parsed = parseToml(toml) as { d1_databases?: Block[]; env?: Record<string, { d1_databases?: Block[] }> };
  return [
    ...(parsed.d1_databases ?? []).map((block) => ({ where: '', ...block })),
    ...Object.entries(parsed.env ?? {}).flatMap(([env, table]) =>
      (table.d1_databases ?? []).map((block) => ({ where: env, ...block })),
    ),
  ];
}

/** `blocks`, each as `<where> <binding> <migrations_table>`, `-` for a block that sets none. */
function journalsOf(blocks: { where: string; binding: string; migrations_table?: string }[]): string[] {
  return blocks.map((b) => `${b.where || 'top'} ${b.binding} ${b.migrations_table ?? '-'}`);
}

describe('a D1 database\'s journal table', () => {
  it('a new D1 journals in __d1_migrations in every env of its package and of a bound worker', async () => {
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addSchema('audit', 'events', { projectRoot: tmpDir });

    const pkg = await readText(path.join(tmpDir, 'edge/d1/audit/wrangler.toml'));
    expect(journalsOf(d1BlocksOf(pkg))).toEqual([
      'top DB_PUBLIC __d1_migrations',
      'top DB_EVENTS __d1_migrations',
      'staging DB_PUBLIC __d1_migrations',
      'staging DB_EVENTS __d1_migrations',
      'production DB_PUBLIC __d1_migrations',
      'production DB_EVENTS __d1_migrations',
    ]);
    const worker = await readText(path.join(tmpDir, 'edge/workers/api/wrangler.toml'));
    expect(journalsOf(d1BlocksOf(worker))).toEqual([
      'top DB_AUDIT __d1_migrations',
      'staging DB_AUDIT __d1_migrations',
      'production DB_AUDIT __d1_migrations',
    ]);
    const generated = await readText(path.join(tmpDir, 'edge/workers/api/src/worker.generated.ts'));
    expect(generated).toContain(
      "{ name: 'DB_AUDIT', kind: 'd1', to: 'audit', package: '@d1/audit', migrationsTable: '__d1_migrations' },",
    );
  });

  it('a D1 added beside a Postgres database of its name journals in every block of its package', async () => {
    await addDatabase('postgres', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'main', { projectRoot: tmpDir });

    const pkg = await readText(path.join(tmpDir, 'edge/d1/main/wrangler.toml'));
    expect(journalsOf(d1BlocksOf(pkg))).toEqual([
      'top DB_PUBLIC __d1_migrations',
      'staging DB_PUBLIC __d1_migrations',
      'production DB_PUBLIC __d1_migrations',
    ]);
  });

  it('a D1 recorded without a journal table keeps wrangler\'s default in every block', async () => {
    await addDatabase('d1', 'audit', { projectRoot: tmpDir });
    // A database recorded before the journal table was: no migrationsTable, no migrations_table.
    const specPath = path.join(tmpDir, '.gco.spec.json');
    const spec = (await readJson(specPath)) as { databases: Record<string, unknown>[] };
    delete spec.databases[0]!['migrationsTable'];
    await writeFile(specPath, JSON.stringify(spec, null, 2), 'utf-8');
    const pkgPath = path.join(tmpDir, 'edge/d1/audit/wrangler.toml');
    await writeFile(pkgPath, (await readText(pkgPath)).replace(/^migrations_table = .*\n/gm, ''), 'utf-8');

    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addSchema('audit', 'events', { projectRoot: tmpDir });

    const pkg = await readText(pkgPath);
    expect(journalsOf(d1BlocksOf(pkg)).filter((line) => !line.endsWith(' -'))).toEqual([]);
    const worker = await readText(path.join(tmpDir, 'edge/workers/api/wrangler.toml'));
    expect(journalsOf(d1BlocksOf(worker))).toEqual(['top DB_AUDIT -', 'staging DB_AUDIT -', 'production DB_AUDIT -']);
    const generated = await readText(path.join(tmpDir, 'edge/workers/api/src/worker.generated.ts'));
    expect(generated).toContain("{ name: 'DB_AUDIT', kind: 'd1', to: 'audit', package: '@d1/audit' },");
    expect(await readJson(specPath)).not.toHaveProperty(['databases', 0, 'migrationsTable']);
  });
});

// ──────────────────────────────────────────────────────────────
// 5. addSchema — add schema to existing D1 DB
// ──────────────────────────────────────────────────────────────

describe('addSchema users to analytics d1 database', () => {
  beforeEach(async () => {
    // Seed a d1 database to add schemas to
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });
  });

  it('creates the schema directory with compliance markers', async () => {
    await addSchema('analytics', 'users', { projectRoot: tmpDir });

    const schemaDir = path.join(tmpDir, 'edge', 'd1', 'analytics', 'users');
    expect(await fileExists(schemaDir)).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'schema.ts'))).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'drizzle.config.ts'))).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'migrations'))).toBe(true);
  });

  it('adds DB_USERS binding to wrangler.toml', async () => {
    await addSchema('analytics', 'users', { projectRoot: tmpDir });

    const wranglerPath = path.join(tmpDir, 'edge', 'd1', 'analytics', 'wrangler.toml');
    const content = await readText(wranglerPath);
    expect(content).toContain('DB_USERS');
    expect(content).toContain('./users/migrations');
    // The rewritten header keeps the typed hint.
    expect(content).toContain('# Run `create-gco-app add schema analytics <name> --type d1` to add a schema.');
  });

  it('appends schema name to database in manifest', async () => {
    await addSchema('analytics', 'users', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const databases = spec['databases'] as { schemas: string[] }[];
    expect(databases[0]?.schemas).toEqual(['public', 'users']);
  });

  it('renders the staging migration of the new schema into release.yml, and refuses an unmarked one first', async () => {
    const release = path.join(tmpDir, '.github', 'workflows', 'release.yml');
    await addSchema('analytics', 'users', { projectRoot: tmpDir });
    const rendered = await readText(release);
    expect(rendered.match(/database-name: \S+/g)).toEqual(['database-name: DB_PUBLIC', 'database-name: DB_USERS']);

    await writeFile(release, rendered.split('\n').slice(1).join('\n'), 'utf-8');
    const before = await treeOf(tmpDir);
    await expect(addSchema('analytics', 'events', { projectRoot: tmpDir })).rejects.toThrow(
      /release\.yml is a file create-gco-app writes, and it is not marked as generated/,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('throws when schema already exists', async () => {
    await addSchema('analytics', 'users', { projectRoot: tmpDir });

    await expect(
      addSchema('analytics', 'users', { projectRoot: tmpDir }),
    ).rejects.toThrow(/already exists/);
  });

  it('throws when database not found', async () => {
    await expect(
      addSchema('nonexistent', 'users', { projectRoot: tmpDir }),
    ).rejects.toThrow(/not found/);
  });
});

// ──────────────────────────────────────────────────────────────
// 5b. addDatabase postgres core
// ──────────────────────────────────────────────────────────────

describe('addDatabase postgres core', () => {
  interface ComposeService {
    image?: string;
    command?: string[];
    configs?: { source: string; target: string }[];
    depends_on?: Record<string, { condition: string }>;
    environment?: Record<string, string>;
  }
  const composeOf = async (): Promise<{
    services: Record<string, ComposeService>;
    configs?: Record<string, { content: string }>;
  }> =>
    parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as {
      services: Record<string, ComposeService>;
      configs?: Record<string, { content: string }>;
    };

  it.each([
    ['user', 'is a Postgres keyword'],
    ['public', 'cannot take a schema named "public"'],
    ['pg_core', 'Postgres reserves names starting with pg_'],
    ['a'.repeat(64), 'at most 63 characters'],
  ])('refuses the database name %j, its first schema name, before writing anything', async (name, reason) => {
    const before = await readText(path.join(tmpDir, '.gco.spec.json'));

    await expect(addDatabase('postgres', name, { projectRoot: tmpDir })).rejects.toThrow(
      `Postgres database name "${name}" is refused: its first schema takes the same name.`,
    );
    await expect(addDatabase('postgres', name, { projectRoot: tmpDir })).rejects.toThrow(reason);
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres'))).toBe(false);
    expect(await readText(path.join(tmpDir, '.gco.spec.json'))).toBe(before);
  });

  it('creates server/postgres/core/ directory with DB-level files', async () => {
    const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    expect(result.db).toEqual({
      type: 'postgres',
      name: 'core',
      path: 'server/postgres/core',
      schemas: ['core'],
    });

    const dbDir = path.join(tmpDir, 'server', 'postgres', 'core');
    expect(await fileExists(dbDir)).toBe(true);
    expect(await fileExists(path.join(dbDir, 'package.json'))).toBe(true);
    expect(await fileExists(path.join(dbDir, 'Dockerfile'))).toBe(true);
    expect(await fileExists(path.join(dbDir, 'migrate.ts'))).toBe(false);
  });

  it('names its first schema after the database, never public', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const dbDir = path.join(tmpDir, 'server', 'postgres', 'core');
    const schemaDir = path.join(dbDir, 'core');
    expect(await fileExists(schemaDir)).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'schema.sql'))).toBe(true);
    expect(await fileExists(path.join(schemaDir, 'migrations'))).toBe(true);
    expect(await fileExists(path.join(dbDir, 'public'))).toBe(false);
    expect(await readText(path.join(schemaDir, 'schema.sql'))).toContain('\nCREATE SCHEMA core;\n');
    expect(await readText(path.join(dbDir, 'tables.ts'))).toContain('export const core = pgSchema("core");\n');
  });

  it('adds postgres to pnpm-workspace.yaml (workspace member like D1)', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
    expect(await fileExists(wsPath)).toBe(true);
    const content = await readText(wsPath);
    expect(content).toContain('server/postgres/core');
  });

  it('appends postgres database to manifest databases list', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const databases = spec['databases'] as Record<string, unknown>[];

    expect(databases).toHaveLength(1);
    expect(databases[0]).toEqual({
      type: 'postgres',
      name: 'core',
      path: 'server/postgres/core',
      schemas: ['core'],
    });
  });

  it('creates the schemas in the dev stack, then runs the migration image on them', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const { services, configs } = await composeOf();
    const url = 'postgres://app:dev_password@postgres-core:5432/core_dev?sslmode=disable';
    expect(services['postgres-core']?.image).toBe('postgres:17-alpine');
    // Outside the `postgres-` prefix, which marks a database container.
    expect(services['schemas-core']).toEqual({
      image: 'postgres:17-alpine',
      command: ['psql', url, '-v', 'ON_ERROR_STOP=1', '-c', 'CREATE SCHEMA IF NOT EXISTS core;'],
      depends_on: { 'postgres-core': { condition: 'service_healthy' } },
    });
    const migrate = services['postgres-migrate-core']!;
    expect(migrate.command).toEqual(['--schemas', 'core']);
    expect(migrate.configs).toEqual([
      { source: 'postgres-migrate-core-migration-db-url', target: '/run/secrets/MIGRATION_DB_URL' },
    ]);
    expect(migrate.environment).toBeUndefined();
    expect(migrate.depends_on).toEqual({ 'schemas-core': { condition: 'service_completed_successfully' } });
    expect(configs?.['postgres-migrate-core-migration-db-url']).toEqual({ content: url });
  });

  it('registers the package with release-please, so a release publishes its migration image', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const config = await readJson(path.join(tmpDir, '.github', 'release-please-config.json')) as {
      packages: Record<string, unknown>;
    };
    expect(config.packages['server/postgres/core']).toEqual({ 'release-type': 'node', component: 'postgres-core' });
    const manifest = await readJson(path.join(tmpDir, '.release-please-manifest.json')) as Record<string, string>;
    expect(manifest['server/postgres/core']).toBe('0.0.0');
  });

  // Each case is red against the earlier function, whose threshold was the scaffold's pin rather than 3.2.0 and which
  // wrote the pin verbatim whatever the entry's shape, except those marked as passing on it too.
  describe('raises a catalog that admits a postgres-migrate below 3.2.0, the release the templates need', () => {
    const writeCatalog = async (range: string): Promise<void> => {
      await writeFile(
        path.join(tmpDir, 'pnpm-workspace.yaml'),
        `packages:\n  - packages/*\ncatalog:\n  '@galanov-and-co/postgres-migrate': ${range}\n  drizzle-orm: ^0.45.2\n`,
        'utf-8',
      );
    };
    const catalogRange = async (): Promise<unknown> =>
      (parseYaml(await readText(path.join(tmpDir, 'pnpm-workspace.yaml'))) as { catalog?: Record<string, unknown> })
        .catalog?.['@galanov-and-co/postgres-migrate'];

    it.each(['^2.0.1', "'^3.0.0 || ^2.0.1'", "'>=2.0.0'", '^3.0.0', '^3.1.0'])(
      'raises the range %s to a caret on the pin',
      async (range) => {
        const pin = await postgresMigratePin();
        await writeCatalog(range);

        const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

        expect(result.catalogChange).toEqual({
          range: `^${pin}`,
          previous: (parseYaml(`v: ${range}`) as { v: string }).v,
        });
        expect(await catalogRange()).toBe(`^${pin}`);
        const workspace = parseYaml(await readText(path.join(tmpDir, 'pnpm-workspace.yaml'))) as {
          catalog: Record<string, string>;
        };
        expect(workspace.catalog['drizzle-orm']).toBe('^0.45.2');
      },
    );

    // Passes on the earlier function too, which wrote the pin whatever the shape.
    it('raises the exact 3.1.0 to the exact pin', async () => {
      const pin = await postgresMigratePin();
      await writeCatalog('3.1.0');

      const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

      expect(result.catalogChange).toEqual({ range: pin, previous: '3.1.0' });
      expect(await catalogRange()).toBe(pin);
    });

    // `^3.3.0` and `link:` pass on the earlier function too, `^3.3.0` only while the pin is at or below 3.3.0;
    // `^3.2.0` and the exact `3.2.0` do not, since its threshold was the pin.
    it.each(['^3.2.0', '3.2.0', '^3.3.0', "'link:../gco-devkit/tools/postgres-migrate'"])('leaves %s', async (range) => {
      await writeCatalog(range);
      const before = await readText(path.join(tmpDir, 'pnpm-workspace.yaml'));

      const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

      expect(result.catalogChange).toBeUndefined();
      expect(await catalogRange()).toBe((parseYaml(`v: ${range}`) as { v: string }).v);
      // The catalog block only: the add also appends the ESLint minimatch floors
      // under `overrides:` after it (gco-devkit#1172).
      expect(
        (await readText(path.join(tmpDir, 'pnpm-workspace.yaml'))).split('catalog:')[1]?.split('overrides:')[0],
      ).toBe(before.split('catalog:')[1]);
    });

    // Passes on the earlier function too.
    it("adds the scaffold's exact pin to a workspace that has no catalog", async () => {
      const pin = await postgresMigratePin();
      const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

      expect(result.catalogChange).toEqual({ range: pin });
      expect(await catalogRange()).toBe(pin);
    });

    // Passes on the earlier function too.
    it("adds a missing entry the way create renders the catalog: single-quoted, in name order, exact", async () => {
      const pin = await postgresMigratePin();
      await writeFile(
        path.join(tmpDir, 'pnpm-workspace.yaml'),
        "packages:\n  - packages/*\ncatalog:\n  '@galanov-and-co/openapi-toolkit': ^2.1.2\n" +
          "  '@galanov-and-co/start-stack': ^2.1.1\n  drizzle-orm: ^0.45.2\n",
        'utf-8',
      );

      const result = await addDatabase('postgres', 'core', { projectRoot: tmpDir });

      expect(result.catalogChange).toEqual({ range: pin });
      const entries =
        "  '@galanov-and-co/openapi-toolkit': ^2.1.2\n" +
        `  '@galanov-and-co/postgres-migrate': ${pin}\n` +
        "  '@galanov-and-co/start-stack': ^2.1.1\n  drizzle-orm: ^0.45.2\n";
      const section = (await readText(path.join(tmpDir, 'pnpm-workspace.yaml'))).split('catalog:\n')[1] ?? '';
      expect(section.slice(0, entries.length)).toBe(entries);
    });

    it('raises it on add schema too', async () => {
      const pin = await postgresMigratePin();
      await addDatabase('postgres', 'core', { projectRoot: tmpDir });
      await writeCatalog('^2.0.1');

      const result = await addSchema('core', 'billing', { projectRoot: tmpDir });

      expect(result.catalogChange).toEqual({ range: `^${pin}`, previous: '^2.0.1' });
      expect(await catalogRange()).toBe(`^${pin}`);
    });

    it('refuses on add schema a range that admits no 2.x or 3.x, leaving the project unchanged', async () => {
      await addDatabase('postgres', 'core', { projectRoot: tmpDir });
      await writeCatalog('^1.0.0');
      const before = await treeOf(tmpDir);

      await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(
        "'@galanov-and-co/postgres-migrate': ^1.0.0 admits no @galanov-and-co/postgres-migrate 3.x",
      );
      expect(await treeOf(tmpDir)).toEqual(before);
    });
  });

  it('says a raise from 2 is a major upgrade for every @postgres/* package, and a raise within 3 or an addition is not', () => {
    const raised = describePostgresMigrateCatalogChange({ range: '^3.2.4', previous: '^2.0.1' });
    expect(raised).toContain('from ^2.0.1 to ^3.2.4, a major upgrade for every @postgres/* package in this project');
    expect(raised).toContain('`db:migrate:staging` and `db:migrate:production` scripts stop working');
    expect(raised).toContain('Run `pnpm install`.');
    expect(describePostgresMigrateCatalogChange({ range: '^3.2.4', previous: '>=2.0.0' })).toContain(
      'a major upgrade',
    );
    const minor = describePostgresMigrateCatalogChange({ range: '^3.2.4', previous: '^3.0.0' });
    expect(minor).toContain("from ^3.0.0 to ^3.2.4, because this scaffold's templates need 3.2.0 or later");
    expect(minor).toContain('from 3.2.0, the Go migration program the migration image builds');
    expect(minor).toContain('`goose-version`');
    expect(minor).not.toContain('major');
    expect(minor).not.toContain('db:migrate:staging');
    expect(describePostgresMigrateCatalogChange({ range: '3.2.4', previous: '3.1.0' })).toContain(
      "from 3.1.0 to 3.2.4, because this scaffold's templates need 3.2.0 or later",
    );
    expect(describePostgresMigrateCatalogChange({ range: '3.2.4' })).toBe(
      'Added @galanov-and-co/postgres-migrate 3.2.4 to the catalog: run `pnpm install`.',
    );
  });

  it('renders its CI caller and the release platforms its image needs', async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });

    const ci = await readText(path.join(tmpDir, '.github', 'workflows', 'postgres-core-ci.yml'));
    expect(ci).toContain('uses: galanov-and-co/gco-devkit/.github/workflows/gco-postgres-ci.yml@v1');
    expect(ci).toContain('database-path: server/postgres/core');
    const release = await readText(path.join(tmpDir, '.github', 'workflows', 'release.yml'));
    expect(release).toContain('platforms: linux/amd64,linux/arm64');
  });
});

/** The Go version the scaffolded go.mod declares, which every rendered Go build image is pinned to. */
const GO_VERSION = /^go\s+(\S+)$/m.exec(
  readFileSync(path.join(import.meta.dirname, '../dependencies/go/go.mod'), 'utf-8'),
)?.[1];

/** create-gco-app 7.0.x's migration image for database `db`, rendered: it builds goose v3.24.0, which
 * postgres-migrate 3.1.0 refuses, and its node stage has no Go to run the pinned one. */
const dockerfile70x = (db: string): string =>
  [
    `FROM golang:${GO_VERSION ?? 'missing-go-directive'}-alpine AS goose-builder`,
    'RUN go install github.com/pressly/goose/v3/cmd/goose@v3.24.0',
    'FROM node:26-slim AS base',
    'WORKDIR /app',
    'COPY --from=goose-builder /go/bin/goose /usr/local/bin/goose',
    'COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./',
    `COPY server/postgres/${db}/ ./server/postgres/${db}/`,
    `RUN pnpm install --frozen-lockfile --filter "@postgres/${db}"`,
    'USER node',
    `WORKDIR /app/server/postgres/${db}`,
    'ENTRYPOINT ["postgres-migrate", "up"]',
    '',
  ].join('\n');

describe('addSchema to a postgres database', () => {
  beforeEach(async () => {
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
  });

  it('refuses public', async () => {
    await expect(addSchema('core', 'public', { projectRoot: tmpDir })).rejects.toThrow(
      'Postgres database "core" cannot take a schema named "public"',
    );
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'public'))).toBe(false);
  });

  it("refuses a schema whose tables.ts constant is an existing schema's", async () => {
    await addSchema('core', 'a1', { projectRoot: tmpDir });

    await expect(addSchema('core', 'a_1', { projectRoot: tmpDir })).rejects.toThrow(
      'the constant schema "a1" of database "core" already has',
    );
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'a_1'))).toBe(false);
  });

  it('refuses a database whose migration image predates --schemas', async () => {
    const dockerfile = path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile');
    const current = await readText(dockerfile);
    await writeFile(
      dockerfile,
      current.replace('ENTRYPOINT ["migrate", "up"]', 'CMD ["pnpm", "db:migrate:local"]'),
      'utf-8',
    );
    expect(await readText(dockerfile)).not.toBe(current);

    await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(
      'Database "core"\'s migration image (server/postgres/core/Dockerfile) has no `ENTRYPOINT ["postgres-migrate", "up"]`',
    );
    await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(
      '@galanov-and-co/postgres-migrate to 3.2.0 or later',
    );
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing'))).toBe(false);
  });

  it('adds a schema to a database whose image is the Go migration program the installed postgres-migrate publishes', async () => {
    const dockerfile = path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile');
    const current = await readText(dockerfile);
    expect(current).toContain('ENTRYPOINT ["migrate", "up"]');
    expect(current).toContain('node_modules/@galanov-and-co/postgres-migrate/go');

    await addSchema('core', 'billing', { projectRoot: tmpDir });

    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing', 'schema.sql'))).toBe(true);
  });

  it('still adds a schema to a database whose 7.1.x image runs postgres-migrate up with the goose it pins', async () => {
    const dockerfile = path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile');
    await writeFile(
      dockerfile,
      dockerfile70x('core')
        .replace(
          'RUN go install github.com/pressly/goose/v3/cmd/goose@v3.24.0',
          'RUN go install "github.com/pressly/goose/v3/cmd/goose@$(cat /goose-version)"',
        )
        .replace(
          'USER node',
          'RUN cat server/postgres/core/node_modules/@galanov-and-co/postgres-migrate/goose-version\nUSER node',
        ),
      'utf-8',
    );

    await addSchema('core', 'billing', { projectRoot: tmpDir });

    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing', 'schema.sql'))).toBe(true);
  });

  it('refuses an image running migrate up that builds no Go migration program from the installed postgres-migrate', async () => {
    const dockerfile = path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile');
    await writeFile(
      dockerfile,
      dockerfile70x('core').replace('ENTRYPOINT ["postgres-migrate", "up"]', 'ENTRYPOINT ["migrate", "up"]'),
      'utf-8',
    );

    await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(
      'Database "core"\'s migration image (server/postgres/core/Dockerfile) has no `ENTRYPOINT ["postgres-migrate", "up"]`',
    );
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing'))).toBe(false);
  });

  it("refuses a 7.0.x migration image that builds a fixed goose, and leaves the catalog on ^3.0.0", async () => {
    // create-gco-app 7.0.x's Dockerfile, rendered: postgres-migrate 3.1.0 refuses its goose v3.24.0, and its
    // node stage has no Go to run the pinned one.
    await writeFile(path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile'), dockerfile70x('core'), 'utf-8');
    const workspacePath = path.join(tmpDir, 'pnpm-workspace.yaml');
    const workspace = (await readText(workspacePath)).replace(
      /'@galanov-and-co\/postgres-migrate': \S+/,
      "'@galanov-and-co/postgres-migrate': ^3.0.0",
    );
    await writeFile(workspacePath, workspace, 'utf-8');

    const refusal = addSchema('core', 'billing', { projectRoot: tmpDir });
    await expect(refusal).rejects.toThrow(
      'Database "core"\'s migration image (server/postgres/core/Dockerfile) never reads ' +
        '@galanov-and-co/postgres-migrate/goose-version',
    );
    await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(
      'Bring the Dockerfile to the current template and @galanov-and-co/postgres-migrate to 3.2.0 or later',
    );
    expect(await readText(workspacePath)).toBe(workspace);
    expect(workspace).toContain("'@galanov-and-co/postgres-migrate': ^3.0.0");
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing'))).toBe(false);
  });

  it('stops on a Dockerfile it cannot read, other than a missing one', async () => {
    const dockerfile = path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile');
    await rm(dockerfile);
    await mkdir(dockerfile);

    await expect(addSchema('core', 'billing', { projectRoot: tmpDir })).rejects.toThrow(/EISDIR/);
    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing'))).toBe(false);
  });

  it('adds a schema to a database with no Dockerfile', async () => {
    await rm(path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile'));

    await addSchema('core', 'billing', { projectRoot: tmpDir });

    expect(await fileExists(path.join(tmpDir, 'server', 'postgres', 'core', 'billing', 'schema.sql'))).toBe(true);
  });

  it('adds the schema to the dev stack, tables.ts and the manifest', async () => {
    const result = await addSchema('core', 'billing', { projectRoot: tmpDir });

    expect(result.tablesStale).toBe(false);
    const dbDir = path.join(tmpDir, 'server', 'postgres', 'core');
    expect(await readText(path.join(dbDir, 'billing', 'schema.sql'))).toContain('\nCREATE SCHEMA billing;\n');
    expect(await readText(path.join(dbDir, 'tables.ts'))).toContain(
      'export const billing = pgSchema("billing");\nexport const core = pgSchema("core");\n',
    );

    const { services } = parseYaml(await readText(path.join(tmpDir, 'compose.yaml'))) as {
      services: Record<string, { command?: string[] }>;
    };
    expect(services['schemas-core']?.command?.at(-1)).toBe(
      'CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS billing;',
    );
    expect(services['postgres-migrate-core']?.command).toEqual(['--schemas', 'core,billing']);

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as { databases: { schemas: string[] }[] };
    expect(spec.databases[0]?.schemas).toEqual(['core', 'billing']);
  });

  it('leaves a tables.ts that holds a table to generate, and says so', async () => {
    const tables = path.join(tmpDir, 'server', 'postgres', 'core', 'tables.ts');
    const withTable = `${await readText(tables)}\nexport const accountsInCore = core.table("accounts", {});\n`;
    await writeFile(tables, withTable, 'utf-8');

    const result = await addSchema('core', 'billing', { projectRoot: tmpDir });

    expect(result.tablesStale).toBe(true);
    expect(await readText(tables)).toBe(withTable);
  });
});

// A go component's Makefile reads the bound database package's goose-version, which postgres-migrate publishes
// from 3.1.0. A 7.0.x project's catalog says ^3.0.0, so `add go` and `add binding` raise it as `add schema` does.
describe("a go component's goose-version raises the postgres-migrate catalog", () => {
  const workspacePath = (): string => path.join(tmpDir, 'pnpm-workspace.yaml');
  const catalogRange = async (): Promise<unknown> =>
    (parseYaml(await readText(workspacePath())) as { catalog?: Record<string, unknown> }).catalog?.[
      '@galanov-and-co/postgres-migrate'
    ];
  // A 7.0.x project: its Postgres database under a ^3.0.0 catalog entry.
  const at70x = async (db: string): Promise<void> => {
    await addDatabase('postgres', db, { projectRoot: tmpDir });
    const workspace = (await readText(workspacePath())).replace(
      /'@galanov-and-co\/postgres-migrate': \S+/,
      "'@galanov-and-co/postgres-migrate': ^3.0.0",
    );
    expect(workspace).toContain("'@galanov-and-co/postgres-migrate': ^3.0.0");
    await writeFile(workspacePath(), workspace, 'utf-8');
  };
  const readsPin = async (component: string, db: string): Promise<void> => {
    expect(await readText(path.join(tmpDir, 'server', component, 'Makefile'))).toContain(
      `GOOSE_VERSION_FILE := $(DB_DIR)/node_modules/@galanov-and-co/postgres-migrate/goose-version`,
    );
    expect(await readText(path.join(tmpDir, 'server', component, 'Makefile'))).toContain(
      `DB_DIR := ../../server/postgres/${db}`,
    );
  };

  it('add go bound to the Postgres database raises ^3.0.0 to a caret on the pin', async () => {
    const pin = await postgresMigratePin();
    await at70x('core');

    const result = await addComponent('go', 'svc', { projectRoot: tmpDir });

    expect(result.component.databases).toEqual(['core']);
    await readsPin('svc', 'core');
    expect(result.catalogChange).toEqual({ range: `^${pin}`, previous: '^3.0.0' });
    expect(await catalogRange()).toBe(`^${pin}`);
  });

  it('add binding a go component to the Postgres database raises ^3.0.0 to a caret on the pin', async () => {
    const pin = await postgresMigratePin();
    await addComponent('go', 'svc', { projectRoot: tmpDir });
    await at70x('core');

    const result = await addBinding('svc', { to: 'core' }, { projectRoot: tmpDir });

    await readsPin('svc', 'core');
    expect(result.catalogChange).toEqual({ range: `^${pin}`, previous: '^3.0.0' });
    expect(await catalogRange()).toBe(`^${pin}`);
  });

  // Passes on the earlier function too: the created project's entry is the pin itself.
  it('leaves a catalog that already admits only 3.2.0 or later, and reports no change', async () => {
    const pin = await postgresMigratePin();
    await addDatabase('postgres', 'core', { projectRoot: tmpDir });
    expect(await catalogRange()).toBe(pin);

    const result = await addComponent('go', 'svc', { projectRoot: tmpDir });

    await readsPin('svc', 'core');
    expect(result.catalogChange).toBeUndefined();
    expect(await catalogRange()).toBe(pin);
  });

  it('a go component bound to no database, and a worker bound to D1, leave a ^3.0.0 catalog alone', async () => {
    await at70x('core');
    await addDatabase('d1', 'edge', { projectRoot: tmpDir });

    const stateless = await addComponent('go', 'svc', { projectRoot: tmpDir, databases: [] });
    const worker = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(stateless.component.databases).toEqual([]);
    expect(await readText(path.join(tmpDir, 'server', 'svc', 'Makefile'))).not.toContain('GOOSE_VERSION_FILE');
    expect(worker.component.bindings).toEqual([{ kind: 'd1', to: 'edge' }]);
    expect(stateless.catalogChange).toBeUndefined();
    expect(worker.catalogChange).toBeUndefined();
    expect(await catalogRange()).toBe('^3.0.0');
  });

  it('add go refuses a 7.0.x migration image before writing anything, the catalog left on ^3.0.0', async () => {
    await at70x('core');
    await writeFile(path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile'), dockerfile70x('core'), 'utf-8');
    const before = await treeOf(tmpDir);

    await expect(addComponent('go', 'svc', { projectRoot: tmpDir })).rejects.toThrow(
      'Database "core"\'s migration image (server/postgres/core/Dockerfile) never reads ' +
        '@galanov-and-co/postgres-migrate/goose-version, so it builds a goose that postgres-migrate 3.2.0, the ' +
        'release the templates need, refuses. Bring the Dockerfile to the current template and ' +
        '@galanov-and-co/postgres-migrate to 3.2.0 or later, then add the component.',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('add binding refuses a 7.0.x migration image before writing anything, the catalog left on ^3.0.0', async () => {
    await addComponent('go', 'svc', { projectRoot: tmpDir });
    await at70x('core');
    await writeFile(path.join(tmpDir, 'server', 'postgres', 'core', 'Dockerfile'), dockerfile70x('core'), 'utf-8');
    const before = await treeOf(tmpDir);

    await expect(addBinding('svc', { to: 'core' }, { projectRoot: tmpDir })).rejects.toThrow(
      'Database "core"\'s migration image (server/postgres/core/Dockerfile) never reads ' +
        '@galanov-and-co/postgres-migrate/goose-version, so it builds a goose that postgres-migrate 3.2.0, the ' +
        'release the templates need, refuses. Bring the Dockerfile to the current template and ' +
        '@galanov-and-co/postgres-migrate to 3.2.0 or later, then bind it.',
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

// ──────────────────────────────────────────────────────────────
// 6. Duplicate detection
// ──────────────────────────────────────────────────────────────

describe('duplicate detection', () => {
  it('throws when adding the same type+name twice', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    await expect(
      addComponent('website', 'main', { projectRoot: tmpDir }),
    ).rejects.toThrow(/already exists/);
  });

  it('allows two workers with different names', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const result = await addComponent('worker', 'notifications', { projectRoot: tmpDir });

    expect(result.component.name).toBe('notifications');

    const spec = await readJson(path.join(tmpDir, '.gco.spec.json')) as Record<string, unknown>;
    const components = spec['components'] as Record<string, string>[];
    expect(components).toHaveLength(2);
  });

  it('refuses a name another type already holds, before writing anything', async () => {
    await addComponent('website', 'docs', { projectRoot: tmpDir });

    await expect(addComponent('worker', 'docs', { projectRoot: tmpDir })).rejects.toThrow(
      /already exists in the manifest \(path: website\/docs\): a component name is unique across types/,
    );
    expect(await fileExists(path.join(tmpDir, 'edge/workers/docs'))).toBe(false);
  });
});

// ──────────────────────────────────────────────────────────────
// 7. migration barriers (per-worker D1 + shared postgres)
// ──────────────────────────────────────────────────────────────

describe('migration barriers', () => {
  it('an unbound worker gets no D1 migration chain and no shared barrier', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'main', { projectRoot: tmpDir });

    const content = await readFile(path.join(tmpDir, 'compose.yaml'), 'utf-8');
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;

    const workerDependsOn = (services['worker-api'] as Record<string, unknown>)['depends_on'];
    expect(workerDependsOn).toBeUndefined();

    // The D1 arrived after the worker, so nothing binds it: no chain for it,
    // and no `migrate-ready` — that barrier now belongs to postgres alone.
    expect(services['worker-d1-migrate-api-main']).toBeUndefined();
    expect(services['d1-migrate-main']).toBeUndefined();
    expect(services['migrate-ready']).toBeUndefined();
  });

  it('a worker bound to two D1s serializes its own migration chain', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addDatabase('d1', 'second', { projectRoot: tmpDir });
    await addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir });
    await addBinding('api', { kind: 'd1', to: 'second' }, { projectRoot: tmpDir });

    const content = await readFile(path.join(tmpDir, 'compose.yaml'), 'utf-8');
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;

    const ready = services['worker-d1-ready-api'] as Record<string, unknown>;
    expect(ready).toBeDefined();
    const readyDependsOn = ready['depends_on'] as Record<string, unknown>;
    expect(readyDependsOn['worker-d1-migrate-api-main']).toBeDefined();
    expect(readyDependsOn['worker-d1-migrate-api-second']).toBeDefined();

    // Both migration containers write ONE worker's Miniflare SQLite persist
    // directory. Compose otherwise starts both barrier dependencies in
    // parallel, which can make the second migration exit SQLITE_BUSY.
    const secondMigrate = services['worker-d1-migrate-api-second'] as Record<string, unknown>;
    const secondDependsOn = secondMigrate['depends_on'] as Record<string, unknown>;
    expect(secondDependsOn['worker-d1-migrate-api-main']).toEqual({
      condition: 'service_completed_successfully',
    });
    // …and both write that worker's own volume, never a shared one.
    expect(secondMigrate['volumes']).toEqual(['wrangler-state-api:/app/edge/.wrangler']);
  });

  it('website-only project has no migrate-ready service in compose', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const content = await readFile(path.join(tmpDir, 'compose.yaml'), 'utf-8');
    const parsed = parseYaml(content) as Record<string, unknown>;
    const services = parsed['services'] as Record<string, unknown>;

    expect(services['migrate-ready']).toBeUndefined();
  });
});

// ──────────────────────────────────────────────────────────────
// 8. Disk-existence checks
// ──────────────────────────────────────────────────────────────

describe('disk-existence checks', () => {
  it('throws when component path already exists on disk', async () => {
    await mkdir(path.join(tmpDir, 'edge', 'workers', 'notifications'), { recursive: true });

    await expect(
      addComponent('worker', 'notifications', { projectRoot: tmpDir }),
    ).rejects.toThrow(/Component "worker\/notifications" already exists on disk at edge\/workers\/notifications/);
  });

  it('throws when database path already exists on disk', async () => {
    await mkdir(path.join(tmpDir, 'edge', 'd1', 'analytics'), { recursive: true });

    await expect(
      addDatabase('d1', 'analytics', { projectRoot: tmpDir }),
    ).rejects.toThrow(/Database "d1\/analytics" already exists on disk at edge\/d1\/analytics/);
  });

  it('throws when schema path already exists on disk', async () => {
    await addDatabase('d1', 'analytics', { projectRoot: tmpDir });
    await mkdir(path.join(tmpDir, 'edge', 'd1', 'analytics', 'users'), { recursive: true });

    await expect(
      addSchema('analytics', 'users', { projectRoot: tmpDir }),
    ).rejects.toThrow(/Schema "users" already exists on disk at edge\/d1\/analytics\/users/);
  });
});

// ──────────────────────────────────────────────────────────────
// 8. Error handling
// ──────────────────────────────────────────────────────────────

describe('error handling', () => {
  it('throws when no .gco.spec.json is found', async () => {
    // Create a temp dir with package.json but no spec
    const emptyDir = path.join(tmpdir(), `empty-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(emptyDir, { recursive: true });
    await writeFile(
      path.join(emptyDir, 'package.json'),
      JSON.stringify({ name: 'no-spec' }),
      'utf-8',
    );

    try {
      await expect(
        addComponent('website', 'main', { projectRoot: emptyDir }),
      ).rejects.toThrow();
    } finally {
      await rm(emptyDir, { recursive: true, force: true });
    }
  });

  it('refuses a Worker whose deployed name would pass 63 characters, before writing anything', async () => {
    // `test-project-<name>-production` is the name plus 24 characters.
    const name = 'w'.repeat(40);
    await expect(addComponent('worker', name, { projectRoot: tmpDir })).rejects.toThrow(
      `worker/${name} would deploy as the Cloudflare Worker "test-project-${name}-production", 64 characters`,
    );
    expect(await fileExists(path.join(tmpDir, 'edge', 'workers', name))).toBe(false);
    await expect(addComponent('worker', 'w'.repeat(39), { projectRoot: tmpDir })).resolves.toBeDefined();
  });
});

// ──────────────────────────────────────────────────────────────
// 9. Project-wide lefthook hooks (introduce-on-add)
// ──────────────────────────────────────────────────────────────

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

/**
 * Helper: seed a project via createProject() so lefthook.yml is rendered with the
 * full template (including pre-push.gco-doctor). Returns the project root path.
 */
async function seedProject(
  components: Record<string, string[]> = {},
): Promise<string> {
  const dir = path.join(
    tmpdir(),
    `cga-add-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  await createProject({
    projectName: 'lefthook-symmetry-test',
    org: 'test-org',
    domain: 'test.dev',
    targetDir: dir,
    components,
    databases: {},
    install: false,
    git: false,
  });
  return dir;
}

async function readLefthook(projectRoot: string): Promise<LefthookDoc> {
  const content = await readText(path.join(projectRoot, 'lefthook.yml'));
  return parseYaml(content) as LefthookDoc;
}

describe('addComponent — project-wide lefthook hooks', () => {
  let seededDir: string | undefined;

  afterEach(async () => {
    if (seededDir) {
      await rm(seededDir, { recursive: true, force: true });
      seededDir = undefined;
    }
  });

  it('adds openapi-codegen-check on the first worker (create-then-add equivalence)', async () => {
    // Branch A: create with components in one call
    const aDir = await seedProject({ worker: ['api'] });
    seededDir = aDir;

    const aDoc = await readLefthook(aDir);

    // Branch B: create with no components, then add worker:api
    const bDir = await seedProject({});
    try {
      await addComponent('worker', 'api', { projectRoot: bDir });

      const bDoc = await readLefthook(bDir);

      // Both branches must have the same openapi-codegen-check entry
      expect(bDoc['pre-commit'].commands['openapi-codegen-check']).toEqual(
        aDoc['pre-commit'].commands['openapi-codegen-check'],
      );
      expect(bDoc['pre-commit'].commands['openapi-codegen-check']).toEqual({
        glob: '*openapi*.yaml',
        run: 'pnpm openapi:codegen:check',
      });

      // gco-doctor must still be there in both branches
      expect(bDoc['pre-push'].commands['gco-doctor']).toEqual(
        aDoc['pre-push'].commands['gco-doctor'],
      );
    } finally {
      await rm(bDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['takes in every spec, in a project whose glob names two', 'packages/openapi/{config,server,edge,common}.yaml', '*openapi*.yaml'],
    ['keeps a glob the project wrote itself', 'packages/openapi/mine.yaml', 'packages/openapi/mine.yaml'],
  ])('openapi-codegen-check %s', async (_case, written, expected) => {
    seededDir = await seedProject({ worker: ['api'] });
    const doc = await readLefthook(seededDir);
    doc['pre-commit'].commands['openapi-codegen-check']!.glob = written;
    await writeFile(path.join(seededDir, 'lefthook.yml'), stringifyYaml(doc), 'utf-8');

    await addComponent('worker', 'owner-api', { projectRoot: seededDir, internal: true });

    const after = await readLefthook(seededDir);
    expect(after['pre-commit'].commands['openapi-codegen-check']?.glob).toBe(expected);
  });

  it('does not add openapi-codegen-check when adding a website', async () => {
    const dir = await seedProject({});
    seededDir = dir;

    await addComponent('website', 'main', { projectRoot: dir });

    const doc = await readLefthook(dir);
    expect(doc['pre-commit'].commands['openapi-codegen-check']).toBeUndefined();
  });

  it('only introduces openapi-codegen-check on the first add (staged introduction)', async () => {
    const dir = await seedProject({ website: ['main'] });
    seededDir = dir;

    // After create, no openapi hook yet
    const before = await readLefthook(dir);
    expect(before['pre-commit'].commands['openapi-codegen-check']).toBeUndefined();

    // After add worker:api, it appears
    await addComponent('worker', 'api', { projectRoot: dir });

    const after = await readLefthook(dir);
    expect(after['pre-commit'].commands['openapi-codegen-check']).toBeDefined();
  });

  it('preserves user edits, additions, and deletions on subsequent add (introduce-on-add contract)', async () => {
    const dir = await seedProject({ website: ['main'] });
    seededDir = dir;

    const lefthookPath = path.join(dir, 'lefthook.yml');

    // Mutate the generated lefthook.yml:
    //   1. Edit main-format's run: to a non-default value
    //   2. Add a custom my-custom-hook under pre-commit.commands
    //   3. Delete main-test-unit entry entirely
    const doc = await readLefthook(dir);
    const mainFormat = doc['pre-commit'].commands['main-format'];
    expect(mainFormat).toBeDefined();
    mainFormat!.run = 'pnpm prettier --check {staged_files}';
    doc['pre-commit'].commands['my-custom-hook'] = { run: 'echo custom' };
    delete doc['pre-commit'].commands['main-test-unit'];
    await writeFile(lefthookPath, stringifyYaml(doc), 'utf-8');

    // Trigger a subsequent add: worker:api should add api-* hooks AND openapi-codegen-check.
    await addComponent('worker', 'api', { projectRoot: dir });

    const after = await readLefthook(dir);
    const preCommit = after['pre-commit'].commands;

    // 1. User edit preserved (dedup-by-name leaves existing entries alone)
    expect(preCommit['main-format']?.run).toBe('pnpm prettier --check {staged_files}');

    // 2. Custom hook preserved
    expect(preCommit['my-custom-hook']).toEqual({ run: 'echo custom' });

    // 3. Deleted hook stays deleted — must NOT be re-added
    expect(preCommit['main-test-unit']).toBeUndefined();

    // New worker hooks added
    expect(preCommit['api-format']).toBeDefined();
    expect(preCommit['api-lint-code']).toBeDefined();

    // openapi-codegen-check introduced on the first worker
    expect(preCommit['openapi-codegen-check']).toBeDefined();
  });
});

// ──────────────────────────────────────────────────────────────
// The `issues:*` block — create/add parity, idempotency, reconciliation
// ──────────────────────────────────────────────────────────────

/**
 * The block is UNGATED: every project gets it, whatever its components. So unlike the
 * OpenAPI block beside it, `updateRootPackageJson` must apply it for every component type,
 * and must repair a project scaffolded before the block existed.
 */
describe('issues:* block — add-mode patch', () => {
  async function createRootOnly(dir: string): Promise<string> {
    const projectRoot = path.join(dir, 'app');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: projectRoot,
      components: {},
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });
    return projectRoot;
  }

  function issuesEntries(pkg: {
    scripts?: Record<string, string>;
  }): Record<string, string> {
    return Object.fromEntries(
      Object.entries(pkg.scripts ?? {}).filter(([name]) => name.startsWith('issues:')),
    );
  }

  it('applies the block on a website add — the type the OpenAPI gate excludes', async () => {
    // A website-only project never trips `component.type !== 'worker' && !== 'go'`, so
    // this is the case an inherited gate would silently skip.
    await addComponent('website', 'main', { projectRoot: tmpDir });

    const pkg = (await readJson(path.join(tmpDir, 'package.json'))) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    expect(issuesEntries(pkg)).toEqual(scriptBlock());
    expect(pkg.devDependencies?.['@galanov-and-co/issues']).toBe('catalog:');
    expect(pkg.scripts?.['openapi:codegen'], 'the OpenAPI block stays gated').toBeUndefined();
  });

  it('repairs a project scaffolded before the block existed', async () => {
    // The fixture manifest in this file's beforeEach is exactly that project: name and
    // version, no scripts key at all.
    await addComponent('mobile', 'app', { projectRoot: tmpDir });

    const pkg = (await readJson(path.join(tmpDir, 'package.json'))) as {
      scripts?: Record<string, string>;
    };
    expect(issuesEntries(pkg)).toEqual(scriptBlock());
  });

  it('produces the same block in add mode as create mode renders', async () => {
    const created = path.join(tmpDir, 'created');
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: created,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
    });

    // Add mode starts from a project scaffolded BEFORE the block existed, otherwise the
    // template puts the block on both sides and the patcher is not load-bearing here.
    const added = await createRootOnly(tmpDir);
    const addedPkgPath = path.join(added, 'package.json');
    const pre = (await readJson(addedPkgPath)) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    for (const name of Object.keys(scriptBlock())) delete pre.scripts[name];
    delete pre.devDependencies['@galanov-and-co/issues'];
    await writeFile(addedPkgPath, JSON.stringify(pre, null, 2) + '\n', 'utf-8');

    await addComponent('worker', 'api', { projectRoot: added });

    const createManifest = (await readJson(path.join(created, 'package.json'))) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const addManifest = (await readJson(path.join(added, 'package.json'))) as {
      scripts?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    // Same block, same values, same verb order — the ordering half is what a
    // set-comparison would miss.
    expect(issuesEntries(addManifest)).toEqual(issuesEntries(createManifest));
    expect(Object.keys(issuesEntries(addManifest))).toEqual(Object.keys(scriptBlock()));
    expect(addManifest.devDependencies?.['@galanov-and-co/issues']).toBe(
      createManifest.devDependencies?.['@galanov-and-co/issues'],
    );
  });

  it('leaves the manifest byte-unchanged on the second and third run', async () => {
    const projectRoot = await createRootOnly(tmpDir);
    const pkgPath = path.join(projectRoot, 'package.json');

    // First run is a worker, so BOTH blocks land and the later runs have nothing left to
    // add — a website first would leave the OpenAPI half outstanding and the third run
    // would legitimately write.
    await updateRootPackageJson(projectRoot, {
      type: 'worker',
      name: 'api',
      path: 'edge/workers/api',
    });
    const afterFirst = await readText(pkgPath);

    await updateRootPackageJson(projectRoot, {
      type: 'worker',
      name: 'edge',
      path: 'edge/workers/edge',
    });
    const afterSecond = await readText(pkgPath);

    await updateRootPackageJson(projectRoot, {
      type: 'website',
      name: 'main',
      path: 'website/main',
    });
    const afterThird = await readText(pkgPath);

    expect(afterSecond, 'second run rewrote the manifest').toBe(afterFirst);
    expect(afterThird, 'third run rewrote the manifest').toBe(afterSecond);
  });

  it('reconciles a differing value in place and reports it', async () => {
    const projectRoot = await createRootOnly(tmpDir);
    const pkgPath = path.join(projectRoot, 'package.json');

    const pkg = (await readJson(pkgPath)) as {
      scripts: Record<string, string>;
      [key: string]: unknown;
    };
    pkg.scripts['issues:start'] = 'pnpm exec issues begin';
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');

    const logged: string[] = [];
    const realLog = console.log;
    console.log = (...args: unknown[]): void => {
      logged.push(args.map(String).join(' '));
    };
    try {
      await updateRootPackageJson(projectRoot, {
        type: 'website',
        name: 'main',
        path: 'website/main',
      });
    } finally {
      console.log = realLog;
    }

    const after = (await readJson(pkgPath)) as { scripts: Record<string, string> };
    expect(after.scripts['issues:start']).toBe('pnpm exec issues start');
    // In place: the reconciled key keeps its position, it is not moved to the end.
    expect(Object.keys(issuesEntries(after))).toEqual(Object.keys(scriptBlock()));
    expect(
      logged.join('\n'),
      'a silently reconciled value is a change nobody sees',
    ).toContain('issues:start');
  });
});

// ──────────────────────────────────────────────────────────────
// openapiConfigChanged: the `add` CLI's codegen notice reads it
// ──────────────────────────────────────────────────────────────

describe('addComponent — openapiConfigChanged', () => {
  it('is false for a website in a project with no Go service or Worker, and true for every later add that changes config.yaml', async () => {
    const config = path.join(tmpDir, 'packages', 'openapi', 'config.yaml');
    const changed = async (type: 'website' | 'go' | 'mobile', name: string): Promise<boolean> => {
      const before = existsSync(config) ? readFileSync(config, 'utf-8') : null;
      const result = await addComponent(type, name, { projectRoot: tmpDir, skipInstall: true });
      const after = existsSync(config) ? readFileSync(config, 'utf-8') : null;
      // The field is what the file did, not a guess from the component type.
      expect(result.openapiConfigChanged).toBe(after !== before);
      // The release-deps notice's field: what release-please-config.json enrolled the component as.
      const releaseConfig = (await readJson(path.join(tmpDir, '.github', 'release-please-config.json'))) as {
        packages: Record<string, { 'release-type': string }>;
      };
      expect(result.releaseDepsPending).toBe(releaseConfig.packages[result.component.path]?.['release-type'] === 'node');
      return result.openapiConfigChanged;
    };

    expect(await changed('website', 'main')).toBe(false);
    expect(await changed('go', 'server')).toBe(true);
    expect(await changed('mobile', 'app')).toBe(true);
    expect(await changed('website', 'admin')).toBe(true);
  }, 240_000);
});

// ──────────────────────────────────────────────────────────────
// add i18n: a worker opts in to the i18n part
// ──────────────────────────────────────────────────────────────

describe('add i18n', () => {
  const WORKER = path.join('edge', 'workers', 'api');

  /** A created project with workers `api` and `edge`, `localizedWorkers` taking the i18n part. */
  async function created(dir: string, localizedWorkers: string[]): Promise<string> {
    await createProject({
      projectName: 'test-project',
      org: 'test-org',
      domain: 'test.example.com',
      targetDir: dir,
      components: { worker: ['api', 'edge'] },
      databases: { d1: ['main'] },
      localizedWorkers,
      install: false,
      git: false,
      seedWiki: false,
    });
    return dir;
  }

  async function componentsOf(root: string): Promise<{ name: string; i18n?: unknown }[]> {
    return ((await readJson(path.join(root, '.gco.spec.json'))) as { components: { name: string; i18n?: unknown }[] })
      .components;
  }

  it('gives a plain worker none of the i18n part, and the flag to the worker create names', async () => {
    const root = await created(path.join(tmpDir, 'app'), ['api']);
    expect((await componentsOf(root)).map((c) => [c.name, c.i18n])).toEqual([
      ['api', true],
      ['edge', undefined],
    ]);
    const edge = path.join(root, 'edge', 'workers', 'edge');
    expect(existsSync(path.join(edge, 'src', 'i18n'))).toBe(false);
    const pkg = (await readJson(path.join(edge, 'package.json'))) as { dependencies: object; devDependencies: object };
    const packages = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)];
    expect(packages.filter((name) => name.startsWith('@formatjs/') || name.startsWith('@galanov-and-co/i18n'))).toEqual([]);
    expect(await readText(path.join(edge, 'wrangler.toml'))).not.toContain('I18N_MODE');
    expect(existsSync(path.join(root, WORKER, 'src', 'i18n', 'request.ts'))).toBe(true);
  }, 240_000);

  it('gives the same files as create --i18n, and a second run changes nothing', async () => {
    const viaCreate = await created(path.join(tmpDir, 'via-create'), ['api']);
    const viaAdd = await created(path.join(tmpDir, 'via-add'), []);
    // A plain worker, neither flag nor piece: its no-op hook is replaced even where the product edited it.
    const hook = path.join(viaAdd, WORKER, 'src', 'i18n-message.ts');
    await writeFile(hook, `${await readText(hook)}// the product's own hook line\n`, 'utf-8');

    const first = await addI18n('api', { projectRoot: viaAdd });
    expect(first.changed).toBe(true);
    expect(await readText(hook)).toBe(await readText(path.join(viaCreate, WORKER, 'src', 'i18n-message.ts')));
    expect(await treeOf(viaAdd)).toEqual(await treeOf(viaCreate));

    const second = await addI18n('api', { projectRoot: viaAdd });
    expect(second.changed).toBe(false);
    expect(await treeOf(viaAdd)).toEqual(await treeOf(viaCreate));
  }, 240_000);

  it('gives a host the same files as create --i18n <host>: its renderer and assets entries, no HTTP piece', async () => {
    /** A created project with worker `api` and host `ledger`, `localizedWorkers` taking the i18n part. */
    async function withHost(dir: string, localizedWorkers: string[]): Promise<string> {
      await createProject({
        projectName: 'test-project',
        org: 'test-org',
        domain: 'test.example.com',
        targetDir: dir,
        components: { worker: ['api'] },
        databases: {},
        durableObjects: ['ledger'],
        localizedWorkers,
        install: false,
        git: false,
        seedWiki: false,
      });
      return dir;
    }
    const HOST = path.join('edge', 'workers', 'ledger');
    const viaCreate = await withHost(path.join(tmpDir, 'via-create'), ['ledger']);
    const viaAdd = await withHost(path.join(tmpDir, 'via-add'), []);
    expect(existsSync(path.join(viaAdd, HOST, 'src', 'i18n'))).toBe(false);

    const first = await addI18n('ledger', { projectRoot: viaAdd });
    expect(first.changed).toBe(true);
    expect(first.component).toMatchObject({ role: 'durable-object', i18n: true });
    expect(await treeOf(viaAdd)).toEqual(await treeOf(viaCreate));
    const host = path.join(viaAdd, HOST);
    expect(existsSync(path.join(host, 'src', 'i18n', 'render.ts'))).toBe(true);
    expect(existsSync(path.join(host, 'src', 'i18n', 'negotiate.ts'))).toBe(false);
    expect(existsSync(path.join(host, 'src', 'i18n-message.ts'))).toBe(false);
    const config = parseToml(await readText(path.join(host, 'wrangler.toml'))) as {
      assets?: { binding?: string };
      env: Record<string, { assets?: unknown; routes?: unknown }>;
    };
    expect(config.assets?.binding).toBe('ASSETS');
    for (const env of ['staging', 'production']) {
      expect(config.env[env]?.assets).toEqual({ directory: './dist/assets', binding: 'ASSETS' });
      expect(config.env[env]?.routes).toBeUndefined();
    }

    const second = await addI18n('ledger', { projectRoot: viaAdd });
    expect(second.changed).toBe(false);
    expect(await treeOf(viaAdd)).toEqual(await treeOf(viaCreate));
  }, 240_000);

  it('gives the same files as add worker --i18n', async () => {
    // A copy of the fresh fixture project beside it: one takes `add worker --i18n`, the other `add worker`, then
    // `add i18n`.
    const other = `${tmpDir}-other`;
    await cp(tmpDir, other, { recursive: true });
    try {
      await addComponent('worker', 'api', { projectRoot: tmpDir, skipInstall: true, i18n: true });
      await addComponent('worker', 'api', { projectRoot: other, skipInstall: true });
      await addI18n('api', { projectRoot: other });
      expect(await treeOf(other)).toEqual(await treeOf(tmpDir));
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  }, 240_000);

  it("keeps a product's own vars and comments in a gco-iam-shaped wrangler.toml, and sets every env's assets", async () => {
    const root = await created(path.join(tmpDir, 'app'), []);
    const file = path.join(root, WORKER, 'wrangler.toml');
    const region = (await readText(file)).slice((await readText(file)).indexOf(BINDINGS_BEGIN_MARK));
    const product = [
      'name = "test-project-api"',
      'main = "src/index.ts"',
      'compatibility_date = "2026-01-01"',
      '',
      "# The product's domains, read by the session code.",
      '[vars]',
      'PRODUCT_DOMAINS = "test.example.com" # one per line in production',
      '',
      '[env.staging]',
      'name = "test-project-api-staging"',
      '# Staging serves one domain.',
      'vars = { PRODUCT_DOMAINS = "staging.test.example.com" } # kept',
      '',
      '[env.production]',
      'name = "test-project-api-production"',
      '',
      '[env.production.vars]',
      'PRODUCT_DOMAINS = "test.example.com"',
      '',
      region,
    ].join('\n');
    await writeFile(file, product, 'utf-8');

    await addI18n('api', { projectRoot: root });
    const edited = await readText(file);
    for (const kept of [
      "# The product's domains, read by the session code.",
      'PRODUCT_DOMAINS = "test.example.com" # one per line in production',
      '# Staging serves one domain.',
      'vars = { PRODUCT_DOMAINS = "staging.test.example.com", I18N_MODE = "staging" } # kept',
    ]) {
      expect(edited).toContain(kept);
    }
    expect(edited.slice(edited.indexOf(BINDINGS_BEGIN_MARK))).toBe(region);
    expect(edited).toContain(BINDINGS_END_MARK);
    const config = parseToml(edited) as unknown as {
      vars: unknown;
      assets: unknown;
      env: Record<string, { vars: unknown; assets: unknown }>;
    };
    expect(config.vars).toEqual({ PRODUCT_DOMAINS: 'test.example.com', I18N_MODE: 'development' });
    expect(config.assets).toEqual({ directory: './public', binding: 'ASSETS' });
    expect(config.env['production']!.vars).toEqual({ PRODUCT_DOMAINS: 'test.example.com', I18N_MODE: 'production' });
    for (const env of ['staging', 'production']) {
      expect(config.env[env]!.assets).toEqual({ directory: './dist/assets', binding: 'ASSETS' });
    }

    expect((await addI18n('api', { projectRoot: root })).changed).toBe(false);
  }, 240_000);

  it('fills in a partial part: records the flag beside the pieces it finds, writes the ones it lacks', async () => {
    const viaCreate = await created(path.join(tmpDir, 'via-create'), ['api']);
    const root = await created(path.join(tmpDir, 'app'), ['api']);
    const worker = path.join(root, WORKER);

    // A worker scaffolded before workers opted in: the part, and no flag. A piece the product edited stays its own.
    const specFile = path.join(root, '.gco.spec.json');
    const spec = (await readJson(specFile)) as { components: Record<string, unknown>[] };
    for (const component of spec.components) delete component['i18n'];
    await writeFile(specFile, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
    const request = path.join(worker, 'src', 'i18n', 'request.ts');
    const own = `${await readText(request)}// the product's own line\n`;
    await writeFile(request, own, 'utf-8');
    const pkgFile = path.join(worker, 'package.json');
    const ownPkg = (await readText(pkgFile)).replace('--max-gzip 332725', '--max-gzip 400000');
    expect(ownPkg).toContain('--max-gzip 400000');
    await writeFile(pkgFile, ownPkg, 'utf-8');
    // The hook it holds is the part's own, so it is kept unnamed.
    const filled = await addI18n('api', { projectRoot: root });
    expect(filled.changed).toBe(true);
    expect(filled.kept).toEqual([]);
    expect((await componentsOf(root)).find((c) => c.name === 'api')?.i18n).toBe(true);
    expect(await readText(request)).toBe(own);
    expect(await readText(pkgFile)).toBe(ownPkg);

    // A worker with the flag that lost a piece, and whose localized-message hook and bundle budget are its own.
    const hook = path.join(worker, 'src', 'i18n-message.ts');
    const ownHook = `${await readText(hook)}// the product's own hook line\n`;
    await writeFile(hook, ownHook, 'utf-8');
    const negotiate = path.join('src', 'i18n', 'negotiate.ts');
    await rm(path.join(worker, negotiate));
    const refilled = await addI18n('api', { projectRoot: root });
    expect(refilled.changed).toBe(true);
    expect(refilled.kept).toEqual([path.posix.join('edge', 'workers', 'api', 'src', 'i18n-message.ts')]);
    expect(await readText(path.join(worker, negotiate))).toBe(await readText(path.join(viaCreate, WORKER, negotiate)));
    expect(await readText(hook)).toBe(ownHook);
    expect(await readText(pkgFile)).toBe(ownPkg);
    expect((await addI18n('api', { projectRoot: root })).changed).toBe(false);
  }, 240_000);

  it('gives a plain worker with a hand-written flag the files create --i18n gives, and keeps a hook the product edited', async () => {
    const viaCreate = await created(path.join(tmpDir, 'via-create'), ['api']);
    const root = await created(path.join(tmpDir, 'app'), []);
    const specFile = path.join(root, '.gco.spec.json');
    const flagByHand = async (name: string): Promise<void> => {
      const spec = (await readJson(specFile)) as { components: Record<string, unknown>[] };
      spec.components.find((c) => c['name'] === name)!['i18n'] = true;
      await writeFile(specFile, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
    };

    // The flag alone: the worker's untouched no-op hook is the role's, so the part's replaces it.
    await flagByHand('api');
    expect((await addI18n('api', { projectRoot: root })).changed).toBe(true);
    expect(await treeOf(root)).toEqual(await treeOf(viaCreate));

    // The flag alone, and a hook the product edited: the hook is the product's.
    await flagByHand('edge');
    const hook = path.join(root, 'edge', 'workers', 'edge', 'src', 'i18n-message.ts');
    const ownHook = `${await readText(hook)}// the product's own hook line\n`;
    await writeFile(hook, ownHook, 'utf-8');
    const kept = await addI18n('edge', { projectRoot: root });
    expect(kept.changed).toBe(true);
    expect(await readText(hook)).toBe(ownHook);
    expect(existsSync(path.join(root, 'edge', 'workers', 'edge', 'src', 'i18n', 'request.ts'))).toBe(true);
    expect(addI18nNotice(kept)).toBe(
      `Gave worker/edge the i18n part in ${root}; run \`pnpm install\` for its packages.\n` +
        'Kept edge/workers/edge/src/i18n-message.ts, which you changed, in place of the part\'s own: it must do what ' +
        "the part's does, or the part's tests fail.",
    );
  }, 240_000);

  it("writes no test that imports a helper a worker scaffolded before workers opted in lacks", async () => {
    // That worker's tests/helpers/test-env.ts has no makeAppBindings, and add i18n never writes that file.
    const root = await created(path.join(tmpDir, 'app'), ['api']);
    const worker = path.join(root, WORKER);
    const testEnv = path.join(worker, 'tests', 'helpers', 'test-env.ts');
    const text = await readText(testEnv);
    const before = text.slice(0, text.indexOf('/**\n * The bindings a request to the app'));
    expect(before).not.toContain('makeAppBindings');
    await writeFile(testEnv, before, 'utf-8');
    // It lacks a piece, and every test of the part, so add i18n writes them all.
    const partTests = path.join(worker, 'tests', 'i18n');
    await rm(partTests, { recursive: true });
    await rm(path.join(worker, 'src', 'i18n', 'negotiate.ts'));

    expect((await addI18n('api', { projectRoot: root })).changed).toBe(true);
    const exported = new Set([...before.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]));
    expect(exported.has('makeTestEnv')).toBe(true);
    const written = await readdir(partTests);
    expect(written.length).toBeGreaterThan(0);
    for (const file of written) {
      const source = await readText(path.join(partTests, file));
      for (const [, names] of source.matchAll(/import \{([^}]*)\} from '@tests\/helpers\/test-env'/g)) {
        for (const name of names!.split(',').map((n) => n.trim()).filter(Boolean)) {
          expect(exported.has(name), `${file} imports ${name}`).toBe(true);
        }
      }
    }
  }, 240_000);

  it('gives the flag to each of two workers that hold the part without it, one add i18n at a time', async () => {
    const root = await created(path.join(tmpDir, 'app'), ['api', 'edge']);
    const specFile = path.join(root, '.gco.spec.json');
    const spec = (await readJson(specFile)) as { components: Record<string, unknown>[] };
    for (const component of spec.components) delete component['i18n'];
    await writeFile(specFile, `${JSON.stringify(spec, null, 2)}\n`, 'utf-8');
    await expect(readCheckedManifest(root)).rejects.toThrow('Worker "api"');

    expect((await addI18n('api', { projectRoot: root })).changed).toBe(true);
    await expect(readCheckedManifest(root)).rejects.toThrow('Worker "edge"');
    expect((await addI18n('edge', { projectRoot: root })).changed).toBe(true);
    expect((await componentsOf(root)).map((c) => [c.name, c.i18n])).toEqual([
      ['api', true],
      ['edge', true],
    ]);
    await expect(readCheckedManifest(root)).resolves.toBeDefined();
  }, 240_000);

  it('refuses a component that is not a worker, and a name the manifest does not hold', async () => {
    await addComponent('website', 'main', { projectRoot: tmpDir, skipInstall: true });
    await expect(addI18n('main', { projectRoot: tmpDir })).rejects.toThrow(/website\/main.*not a worker/);
    await expect(addI18n('nope', { projectRoot: tmpDir })).rejects.toThrow(/"nope" not found/);
  }, 240_000);
});

// ──────────────────────────────────────────────────────────────
// The project's catalog: what `add` writes into it, and what it refuses before writing anything
// ──────────────────────────────────────────────────────────────

describe("add keeps the project's catalog sufficient for the files it writes", () => {
  const WORKSPACE = 'pnpm-workspace.yaml';
  const sources = async (): Promise<Record<string, string>> => (await getDependencySources()).catalog;
  const major = (version: string): number => Number(version.split('.')[0]);
  const I18N = '@galanov-and-co/i18n';
  const DOCTOR = '@galanov-and-co/gco-doctor';
  const I18N_CLI = '@galanov-and-co/i18n-cli';
  const TOOLKIT = '@galanov-and-co/openapi-toolkit';
  /** i18n's needed floor's release line: the cases below spell i18n's ranges from it, not from a fixed major. */
  const I18N_LINE = semver.major(NEEDED_FLOORS[I18N]!);
  /**
   * The scaffold's i18n pin, for a case that expects `add` to raise an entry to it: the pin must be on the needed
   * floor's release line. A pin past that line fails here first, and the floor may then be stale: check its rows in
   * `first-party-floors.test.ts`.
   */
  const i18nPinOnFloorLine = async (): Promise<string> => {
    const value = (await sources())[I18N]!;
    expect(semver.satisfies(value, `^${NEEDED_FLOORS[I18N]}`), `${I18N} ${value} is off its floor's line`).toBe(true);
    return value;
  };

  /** The scaffold's whole default catalog, as `create` renders it, with `edit` applied to its entries. */
  async function writeCatalog(edit: (catalog: Record<string, string>) => void): Promise<void> {
    const catalog = { ...(await sources()) };
    edit(catalog);
    await writeFile(path.join(tmpDir, WORKSPACE), stringifyYaml({ packages: [], catalog }), 'utf-8');
  }
  const catalogOf = async (): Promise<Record<string, string>> =>
    (parseYaml(await readText(path.join(tmpDir, WORKSPACE))) as { catalog: Record<string, string> }).catalog;

  const SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

  /** Every `package.json` in the project outside `node_modules`, parsed, by relative path. */
  async function packageFiles(): Promise<Map<string, Record<string, unknown>>> {
    const files = new Map<string, Record<string, unknown>>();
    for (const entry of await readdir(tmpDir, { recursive: true, withFileTypes: true })) {
      const file = path.relative(tmpDir, path.join(entry.parentPath, entry.name));
      if (!entry.isFile() || entry.name !== 'package.json' || file.split(path.sep).includes('node_modules')) continue;
      files.set(file, JSON.parse(await readText(path.join(tmpDir, file))) as Record<string, unknown>);
    }
    return files;
  }

  /** Each dependency entry of `pkg`, keyed by its section and name. */
  const entriesOf = (pkg: Record<string, unknown>): { key: string; name: string; spec: unknown }[] =>
    SECTIONS.flatMap((section) =>
      Object.entries((pkg[section] ?? {}) as Record<string, unknown>).map(([name, spec]) => ({
        key: `${section} ${name}`,
        name,
        spec,
      })),
    );

  /**
   * The default-catalog names the add's writes use, read from the files on disk: every one in a component's or
   * database's `package.json` the add wrote or edited, and each root `package.json` entry it added.
   */
  function namesTheWritesUse(
    before: Map<string, Record<string, unknown>>,
    after: Map<string, Record<string, unknown>>,
  ): string[] {
    const names = new Set<string>();
    for (const [file, pkg] of after) {
      const previous = before.get(file);
      if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(pkg)) continue;
      const held = new Set(file === 'package.json' && previous ? entriesOf(previous).map(({ key }) => key) : []);
      for (const { key, name, spec } of entriesOf(pkg)) if (spec === 'catalog:' && !held.has(key)) names.add(name);
    }
    return [...names].sort();
  }

  const noSetup = (): Promise<void> => Promise.resolve();

  // One run of each add on a catalog that suffices: the names it checks are exactly the names its writes use. A
  // `package.json` path whose names the check drops fails here. `add schema` writes no `package.json` and checks
  // postgres-migrate by name, its row's last value; a Go service bound to Postgres does too, and is covered by the raise
  // and refusal rows instead. `add website` also checks the names only its mode switch writes, that row's last value.
  it.each<[string, () => Promise<unknown>, () => Promise<unknown>, string[]?]>([
    [
      'add website',
      noSetup,
      () => addComponent('website', 'web', { projectRoot: tmpDir }),
      ['@astrojs/cloudflare', '@cloudflare/workers-types', 'cf'],
    ],
    ['add worker', noSetup, () => addComponent('worker', 'api', { projectRoot: tmpDir })],
    ['add mobile', noSetup, () => addComponent('mobile', 'app', { projectRoot: tmpDir })],
    [
      'add go',
      noSetup,
      () => addComponent('go', 'svc', { projectRoot: tmpDir, skipGoModTidy: true }),
    ],
    ['add database d1', noSetup, () => addDatabase('d1', 'main', { projectRoot: tmpDir })],
    ['add database postgres', noSetup, () => addDatabase('postgres', 'main', { projectRoot: tmpDir })],
    [
      'add schema d1',
      () => addDatabase('d1', 'main', { projectRoot: tmpDir }),
      () => addSchema('main', 'ledger', { projectRoot: tmpDir }),
    ],
    [
      'add schema postgres',
      () => addDatabase('postgres', 'main', { projectRoot: tmpDir }),
      () => addSchema('main', 'ledger', { projectRoot: tmpDir }),
      ['@galanov-and-co/postgres-migrate'],
    ],
    [
      'add binding',
      async () => {
        await addDatabase('d1', 'main', { projectRoot: tmpDir });
        await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
      },
      () => addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir }),
    ],
    [
      'add i18n',
      () => addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] }),
      () => addI18n('api', { projectRoot: tmpDir }),
    ],
  ])('%s checks exactly the default-catalog names its writes use', async (_add, setup, run, byName = []) => {
    await writeCatalog(() => undefined);
    await setup();
    const before = await packageFiles();
    vi.mocked(planCatalog).mockClear();

    await run();

    const checked = new Set(vi.mocked(planCatalog).mock.calls.flatMap(([, names]) => [...names]));
    expect([...checked].sort()).toEqual([...namesTheWritesUse(before, await packageFiles()), ...byName].sort());
  }, 240_000);

  it('writes a name the catalog lacks at the scaffold value, and reports the line', async () => {
    const plugin = (await sources())['@cloudflare/vitest-plugin']!;
    await writeCatalog((catalog) => {
      delete catalog['@cloudflare/vitest-plugin'];
    });

    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual([{ name: '@cloudflare/vitest-plugin', range: plugin }]);
    expect((await catalogOf())['@cloudflare/vitest-plugin']).toBe(plugin);
  });

  it('writes every name the website\'s mode switch installs, at the scaffold value', async () => {
    const names = ['@astrojs/cloudflare', '@cloudflare/workers-types', 'cf'];
    const pins = await sources();
    await writeCatalog((catalog) => {
      for (const name of names) delete catalog[name];
    });

    const result = await addComponent('website', 'web', { projectRoot: tmpDir });

    expect([...result.catalogChanges].sort((a, b) => (a.name < b.name ? -1 : 1))).toEqual(
      names.map((name) => ({ name, range: pins[name]! })),
    );
  });

  it('reports the lines a new host writes into the catalog', async () => {
    const plugin = (await sources())['@cloudflare/vitest-plugin']!;
    await writeCatalog((catalog) => {
      delete catalog['@cloudflare/vitest-plugin'];
    });

    const result = await addDurableObject('tenant', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual([{ name: '@cloudflare/vitest-plugin', range: plugin }]);
  });

  // A caret on a prerelease of the floor's line's first release admits a release below the floor within its major.
  it('raises a first-party entry below its needed floor within its major, and reports the line', async () => {
    const i18n = await i18nPinOnFloorLine();
    const below = `^${I18N_LINE}.0.0-0`;
    await writeCatalog((catalog) => {
      catalog[I18N] = below;
    });

    const result = await addComponent('worker', 'api', { projectRoot: tmpDir, i18n: true });

    expect(result.catalogChanges).toEqual([{ name: I18N, range: `^${i18n}`, previous: below }]);
    expect((await catalogOf())['@galanov-and-co/i18n']).toBe(`^${i18n}`);
  });

  // `@redocly/cli` reaches the catalog through `packages/openapi/package.json` alone, `@galanov-and-co/issues` through
  // the root `package.json` alone: neither is in the worker's own.
  it("writes the names add worker needs at the project's root", async () => {
    const scaffold = await sources();
    await writeCatalog((catalog) => {
      delete catalog['@redocly/cli'];
      delete catalog['@galanov-and-co/issues'];
    });

    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual(
      expect.arrayContaining([
        { name: '@redocly/cli', range: scaffold['@redocly/cli'] },
        { name: '@galanov-and-co/issues', range: scaffold['@galanov-and-co/issues'] },
      ]),
    );
    const catalog = await catalogOf();
    expect([catalog['@redocly/cli'], catalog['@galanov-and-co/issues']]).toEqual([
      scaffold['@redocly/cli'],
      scaffold['@galanov-and-co/issues'],
    ]);
  });

  it("writes the names add go needs at the project's root and in packages/openapi", async () => {
    const scaffold = await sources();
    await writeCatalog((catalog) => {
      delete catalog['orval'];
      delete catalog['@redocly/cli'];
    });

    const result = await addComponent('go', 'svc', { projectRoot: tmpDir, skipGoModTidy: true });

    expect(result.catalogChanges).toEqual(
      expect.arrayContaining([
        { name: 'orval', range: scaffold['orval'] },
        { name: '@redocly/cli', range: scaffold['@redocly/cli'] },
      ]),
    );
  });

  // `renderOpenapiPackage` writes the whole of `packages/openapi/` again, when it is absent, on any add of a component
  // while the project holds a worker or a Go service.
  it('writes the names packages/openapi needs when add website writes that package again for an existing worker', async () => {
    const scaffold = await sources();
    await writeCatalog(() => undefined);
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await rm(path.join(tmpDir, 'packages', 'openapi'), { recursive: true, force: true });
    await editCatalog((catalog) => {
      delete catalog['@redocly/cli'];
    });

    const result = await addComponent('website', 'web', { projectRoot: tmpDir, skipInstall: true });

    expect(existsSync(path.join(tmpDir, 'packages', 'openapi', 'package.json'))).toBe(true);
    expect(result.catalogChanges).toEqual(
      expect.arrayContaining([{ name: '@redocly/cli', range: scaffold['@redocly/cli'] }]),
    );
    expect((await catalogOf())['@redocly/cli']).toBe(scaffold['@redocly/cli']);
  });

  it('writes nothing to a catalog that already suffices', async () => {
    await writeCatalog(() => undefined);
    const before = await catalogOf();

    const result = await addComponent('worker', 'api', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual([]);
    expect(await catalogOf()).toEqual(before);
  });

  it('refuses an entry a major behind before writing anything, naming it, the major and the upgrade guide', async () => {
    const vitest = major((await sources())['vitest']!);
    await writeCatalog((catalog) => {
      catalog['vitest'] = `^${vitest - 1}.0.0`;
      catalog[DOCTOR] = '^4.0.0';
    });
    const before = await treeOf(tmpDir);

    const refusal = addComponent('worker', 'api', { projectRoot: tmpDir });

    await expect(refusal).rejects.toThrow(
      `Nothing was changed: the catalog in ${path.join(tmpDir, WORKSPACE)} is too old for the files this add writes:\n` +
        `  vitest: ^${vitest - 1}.0.0 admits no vitest ${vitest}.x\n` +
        `  '${DOCTOR}': ^4.0.0 admits no ${DOCTOR} ${semver.major(NEEDED_FLOORS[DOCTOR]!)}.x\n` +
        'Updating it can need changes elsewhere in the project: take the sections of the upgrade guide in order, from ' +
        `the first one the project does not carry yet, then run the command again: ${UPGRADE_HOWTO_URL}`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  // A root tool is named by none of the files these adds write: `add worker` names i18n-cli only with i18n, and a second
  // Go service finds openapi-toolkit in the root `package.json` already.
  const addD1 = () => addDatabase('d1', 'main', { projectRoot: tmpDir });
  const addPostgres = () => addDatabase('postgres', 'main', { projectRoot: tmpDir });
  const addWorker = () => addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
  const addHost = () => addDurableObject('tenant', { projectRoot: tmpDir });
  const addGo = (name: string) => addComponent('go', name, { projectRoot: tmpDir, skipGoModTidy: true });
  const addLedger = () => addSchema('main', 'ledger', { projectRoot: tmpDir });
  it.each<[string, string, () => Promise<unknown>, () => Promise<{ catalogChanges: unknown }>]>([
    ['add website', DOCTOR, noSetup, () => addComponent('website', 'web', { projectRoot: tmpDir, skipInstall: true })],
    ['add worker', DOCTOR, noSetup, addWorker],
    ['add mobile', DOCTOR, noSetup, () => addComponent('mobile', 'app', { projectRoot: tmpDir })],
    ['add go', DOCTOR, noSetup, () => addGo('svc')],
    ['add database d1', DOCTOR, noSetup, addD1],
    ['add database postgres', DOCTOR, noSetup, addPostgres],
    ['add schema d1', DOCTOR, addD1, addLedger],
    ['add schema postgres', DOCTOR, addPostgres, addLedger],
    [
      'add binding d1',
      DOCTOR,
      async () => {
        await addD1();
        await addWorker();
      },
      () => addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir }),
    ],
    [
      'add binding durable-object',
      DOCTOR,
      async () => {
        await addWorker();
        await addHost();
      },
      () => addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: tmpDir }),
    ],
    ['add i18n', DOCTOR, addWorker, () => addI18n('api', { projectRoot: tmpDir })],
    ['add durable-object', DOCTOR, noSetup, addHost],
    [
      'add durable-object --class',
      DOCTOR,
      addHost,
      () => addDurableObject('tenant', { projectRoot: tmpDir, className: 'Ledger' }),
    ],
    ['add worker without i18n', I18N_CLI, noSetup, addWorker],
    ['add durable-object', I18N_CLI, noSetup, addHost],
    ['a second add go', TOOLKIT, () => addGo('svc'), () => addGo('jobs')],
  ])('%s holds the root tool %s to its floor: refuses it a line behind, raises it within its line', async (_add, tool, setup, run) => {
    const floor = NEEDED_FLOORS[tool]!;
    const line = semver.major(floor);
    const pinned = (await sources())[tool]!;
    await writeCatalog(() => undefined);
    await setup();
    await editCatalog((catalog) => {
      catalog[tool] = `^${line - 1}.0.0`;
    });
    const before = await treeOf(tmpDir);

    await expect(run()).rejects.toThrow(`  '${tool}': ^${line - 1}.0.0 admits no ${tool} ${line}.x\n`);
    expect(await treeOf(tmpDir)).toEqual(before);

    const previous = `^${line}.0.0`;
    await editCatalog((catalog) => {
      catalog[tool] = previous;
    });
    const range = `^${semver.satisfies(pinned, `^${floor}`) ? pinned : floor}`;
    expect((await run()).catalogChanges).toEqual([{ name: tool, range, previous }]);
    expect((await catalogOf())[tool]).toBe(range);
  }, 240_000);

  it('adds no root tool to a catalog that has none', async () => {
    await writeCatalog((catalog) => {
      delete catalog[DOCTOR];
      delete catalog[I18N_CLI];
    });

    expect((await addComponent('worker', 'api', { projectRoot: tmpDir })).catalogChanges).toEqual([]);
    const catalog = await catalogOf();
    expect([catalog[DOCTOR], catalog[I18N_CLI]]).toEqual([undefined, undefined]);
  });

  it('names every entry a major behind at once', async () => {
    const cli = major(NEEDED_FLOORS['@galanov-and-co/i18n-cli']!);
    await writeCatalog((catalog) => {
      catalog['@galanov-and-co/i18n-cli'] = `^${cli - 1}.0.0`;
      catalog['@galanov-and-co/openapi-toolkit'] = '^1.0.0';
    });

    await expect(addComponent('worker', 'api', { projectRoot: tmpDir, i18n: true })).rejects.toThrow(
      `  '@galanov-and-co/i18n-cli': ^${cli - 1}.0.0 admits no @galanov-and-co/i18n-cli ${cli}.x\n` +
        "  '@galanov-and-co/openapi-toolkit': ^1.0.0 admits no @galanov-and-co/openapi-toolkit 2.x\n",
    );
  });

  it('refuses add database on a d1-migrate a major behind, leaving the project unchanged', async () => {
    const d1 = major(NEEDED_FLOORS['@galanov-and-co/d1-migrate']!);
    await writeCatalog((catalog) => {
      catalog['@galanov-and-co/d1-migrate'] = `^${d1 - 1}.0.0`;
    });
    const before = await treeOf(tmpDir);

    await expect(addDatabase('d1', 'main', { projectRoot: tmpDir })).rejects.toThrow(
      `'@galanov-and-co/d1-migrate': ^${d1 - 1}.0.0 admits no @galanov-and-co/d1-migrate ${d1}.x`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('refuses add mobile on a mobile catalog that lacks a name the app takes from it, leaving the project unchanged', async () => {
    const { catalogs } = await getDependencySources();
    const mobile = { ...catalogs['mobile'] };
    delete mobile['@react-native/metro-config'];
    await writeCatalog(() => undefined);
    const wsPath = path.join(tmpDir, WORKSPACE);
    const workspace = parseYaml(await readFile(wsPath, 'utf-8')) as Record<string, unknown>;
    await writeFile(wsPath, stringifyYaml({ ...workspace, catalogs: { expo: catalogs['expo'], mobile } }));
    const before = await treeOf(tmpDir);

    await expect(addComponent('mobile', 'app', { projectRoot: tmpDir })).rejects.toThrow(
      `Nothing was changed: ${wsPath} lacks catalog entries the files this add writes need:\n` +
        "  catalogs.mobile: '@react-native/metro-config'\n" +
        'Adding one can need changes elsewhere in the project: take the sections of the upgrade guide in order, from ' +
        `the first one the project does not carry yet, then run the command again: ${UPGRADE_HOWTO_URL}`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it('writes the names add database needs', async () => {
    const d1 = (await sources())['@galanov-and-co/d1-migrate']!;
    await writeCatalog((catalog) => {
      delete catalog['@galanov-and-co/d1-migrate'];
    });

    const result = await addDatabase('d1', 'main', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual([{ name: '@galanov-and-co/d1-migrate', range: d1 }]);
  });

  it('checks the names in the worker package.json that add i18n edits, and add binding then writes no catalog line', async () => {
    await writeCatalog(() => undefined);
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
    const i18n = await i18nPinOnFloorLine();
    const below = `${I18N_LINE}.0.0-rc.1`;
    await editCatalog((catalog) => {
      catalog[I18N] = below;
    });
    const before = await treeOf(tmpDir);
    const formatjs = (await sources())['@formatjs/intl-datetimeformat']!;
    await editCatalog((catalog) => {
      catalog['@formatjs/intl-datetimeformat'] = `^${major(formatjs) - 1}.0.0`;
    });
    const refusedTree = await treeOf(tmpDir);

    await expect(addI18n('api', { projectRoot: tmpDir })).rejects.toThrow(
      `'@formatjs/intl-datetimeformat': ^${major(formatjs) - 1}.0.0 admits no @formatjs/intl-datetimeformat ${major(formatjs)}.x`,
    );
    expect(await treeOf(tmpDir)).toEqual(refusedTree);

    await writeFile(path.join(tmpDir, WORKSPACE), before[WORKSPACE]!, 'utf-8');
    const given = await addI18n('api', { projectRoot: tmpDir });
    expect(given.catalogChanges).toEqual([{ name: I18N, range: i18n, previous: below }]);

    const bound = await addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir });
    expect(bound.catalogChanges).toEqual([]);
  }, 240_000);

  it('writes the name add binding needs in the worker package.json, and reports the line', async () => {
    const drizzle = (await sources())['drizzle-orm']!;
    await writeCatalog(() => undefined);
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
    await editCatalog((catalog) => {
      delete catalog['drizzle-orm'];
    });

    const bound = await addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir });

    expect(bound.catalogChanges).toEqual([{ name: 'drizzle-orm', range: drizzle }]);
    expect((await catalogOf())['drizzle-orm']).toBe(drizzle);
  }, 240_000);

  it('checks a name the worker package.json already holds when add binding edits it', async () => {
    const typescript = (await sources())['typescript']!;
    await writeCatalog(() => undefined);
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
    await editCatalog((catalog) => {
      catalog['typescript'] = `^${major(typescript) - 1}.0.0`;
    });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir })).rejects.toThrow(
      `typescript: ^${major(typescript) - 1}.0.0 admits no typescript ${major(typescript)}.x`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  }, 240_000);

  it('refuses add binding on a drizzle-orm a minor line behind below 1.0.0, leaving the project unchanged', async () => {
    const drizzle = (await sources())['drizzle-orm']!;
    expect(major(drizzle)).toBe(0);
    const minor = Number(drizzle.split('.')[1]);
    await writeCatalog(() => undefined);
    await addDatabase('d1', 'main', { projectRoot: tmpDir });
    await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
    await editCatalog((catalog) => {
      catalog['drizzle-orm'] = `^0.${minor - 1}.0`;
    });
    const before = await treeOf(tmpDir);

    await expect(addBinding('api', { kind: 'd1', to: 'main' }, { projectRoot: tmpDir })).rejects.toThrow(
      `  drizzle-orm: ^0.${minor - 1}.0 admits no drizzle-orm 0.${minor}.x\n`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  }, 240_000);

  // The worker's `package.json` already names i18n, and the merge leaves that line as it is; the part `add i18n` writes
  // still needs the floor. A caret on the line before the floor's is what a project made before that line holds.
  it.each([
    [`^${I18N_LINE}.0.0-0`, 'raises it to the pin'],
    [`^${I18N_LINE - 1}.2.0`, 'refuses it, leaving the project unchanged'],
  ])('checks the i18n a flagged worker already names when add i18n fills a piece: at %s it %s', async (range, outcome) => {
    const i18n = await i18nPinOnFloorLine();
    await writeCatalog(() => undefined);
    const added = await addComponent('worker', 'api', { projectRoot: tmpDir, i18n: true });
    const workerPackage = path.join(tmpDir, added.component.path, 'package.json');
    const pkg = JSON.parse(await readText(workerPackage)) as { scripts: Record<string, string> };
    delete pkg.scripts['i18n:sync'];
    await writeFile(workerPackage, `${JSON.stringify(pkg, null, 2)}\n`, 'utf-8');
    await editCatalog((catalog) => {
      catalog['@galanov-and-co/i18n'] = range;
    });
    const before = await treeOf(tmpDir);

    if (outcome.startsWith('refuses')) {
      await expect(addI18n('api', { projectRoot: tmpDir })).rejects.toThrow(
        `  '${I18N}': ${range} admits no ${I18N} ${I18N_LINE}.x\n`,
      );
      expect(await treeOf(tmpDir)).toEqual(before);
    } else {
      const given = await addI18n('api', { projectRoot: tmpDir });
      expect(given.catalogChanges).toEqual([{ name: I18N, range: `^${i18n}`, previous: range }]);
      expect((await catalogOf())[I18N]).toBe(`^${i18n}`);
    }
  }, 240_000);

  // The root already holds `@galanov-and-co/issues`, so `add website` writes no root entry, and checks none.
  it('does not check a root entry the add leaves as it is', async () => {
    const issues = major((await sources())['@galanov-and-co/issues']!);
    const root = JSON.parse(await readText(path.join(tmpDir, 'package.json'))) as {
      devDependencies?: Record<string, string>;
    };
    root.devDependencies = { ...root.devDependencies, '@galanov-and-co/issues': 'catalog:' };
    await writeFile(path.join(tmpDir, 'package.json'), `${JSON.stringify(root, null, 2)}\n`, 'utf-8');
    await writeCatalog((catalog) => {
      catalog['@galanov-and-co/issues'] = `^${issues - 1}.0.0`;
    });

    const result = await addComponent('website', 'web', { projectRoot: tmpDir, skipInstall: true });

    expect(result.catalogChanges).toEqual([]);
    expect((await catalogOf())['@galanov-and-co/issues']).toBe(`^${issues - 1}.0.0`);
  });

  // A second worker leaves the existing `packages/openapi/package.json` as it is, so it checks none of its names.
  it('does not check an existing packages/openapi entry the add leaves as it is', async () => {
    const redocly = major((await sources())['@redocly/cli']!);
    await writeCatalog(() => undefined);
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    const openapiPackage = await readText(path.join(tmpDir, 'packages', 'openapi', 'package.json'));
    await editCatalog((catalog) => {
      catalog['@redocly/cli'] = `^${redocly - 1}.0.0`;
    });

    const result = await addComponent('worker', 'edge', { projectRoot: tmpDir });

    expect(result.catalogChanges).toEqual([]);
    expect(await readText(path.join(tmpDir, 'packages', 'openapi', 'package.json'))).toBe(openapiPackage);
    expect((await catalogOf())['@redocly/cli']).toBe(`^${redocly - 1}.0.0`);
  }, 240_000);
});

describe("add refuses on the i18n preflight before writing anything (gco-devkit#1385)", () => {
  it('refuses add website on a project resolving an @galanov-and-co/i18n below the one gco-i18n compiles for', async () => {
    await installAtRoot('@galanov-and-co/i18n', '2.0.0');
    const before = await treeOf(tmpDir);

    await expect(addComponent('website', 'docs', { projectRoot: tmpDir })).rejects.toThrow(
      /nothing was changed.*installed 2\.0\.0; gco-i18n .* compiles for/s,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  // The date install is read through the components that ship date data, so this project, which has none yet, passes
  // the preflight before the write, and the row refuses only once the website is in the spec.
  it('leaves no write behind when a row that needs the written files refuses', async () => {
    await installAtRoot('@formatjs/intl-datetimeformat', '7.0.0');
    const before = await treeOf(tmpDir);

    await expect(addComponent('website', 'docs', { projectRoot: tmpDir })).rejects.toThrow(/nothing was changed/);
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  // add i18n runs no preflight before it writes: its rollback alone leaves the project as it was.
  it('add i18n refused by the sync leaves the project unchanged', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir, databases: [] });
    await installAtRoot('@galanov-and-co/i18n', '2.0.0');
    const before = await treeOf(tmpDir);

    await expect(addI18n('api', { projectRoot: tmpDir })).rejects.toThrow(/nothing was changed/);
    expect(await treeOf(tmpDir)).toEqual(before);
  }, 240_000);
});

// create-gco-app's own i18n-cli is the newest of its range, and a project pins one release; the preflight refuses a tool
// that is not the release the project resolves, so these pass only when both the preflight and the sync run the
// project's.
describe('add runs the i18n-cli the project has installed (gco-devkit#1988)', () => {
  it.each([
    ['website', {}, 'website/docs/src/i18n/messages.d.ts'],
    ['mobile', {}, 'mobile/docs/src/utils/i18n/messages.d.ts'],
    ['worker', { i18n: true }, 'edge/workers/docs/src/i18n/catalog.ts'],
  ] as const)('add %s syncs a project on another release of the same major', async (type, options, written) => {
    await installOtherI18nCli();

    await addComponent(type, 'docs', { ...options, projectRoot: tmpDir, skipInstall: true });

    expect(await fileExists(path.join(tmpDir, written))).toBe(true);
  }, 240_000);

  it('add i18n syncs a project on another release of the same major', async () => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await installOtherI18nCli();

    expect((await addI18n('api', { projectRoot: tmpDir })).changed).toBe(true);
    expect(await fileExists(path.join(tmpDir, 'edge/workers/api/src/i18n/catalog.ts'))).toBe(true);
  }, 240_000);

  // The project's tool loads its own i18n, which can be newer than the one the project pins: its own
  // `gco-i18n sync` refuses that project too, so `add` does, with that tool's report.
  it("refuses, with nothing written, what the project's own tool refuses", async () => {
    await installOtherI18nCli();
    await installAtRoot('@galanov-and-co/i18n', '2.0.0');
    const before = await treeOf(tmpDir);

    await expect(addComponent('website', 'docs', { projectRoot: tmpDir })).rejects.toThrow(
      `installed 2.0.0; gco-i18n ${OTHER_I18N_CLI} compiles for`,
    );
    expect(await treeOf(tmpDir)).toEqual(before);
  });

  it.each([
    ['of an older major', () => installAtRoot(I18N_CLI, `${BUNDLED_I18N_CLI_MAJOR - 1}.9.9`), /needs .* or later.*pnpm install/s],
    ['of a newer major', () => installAtRoot(I18N_CLI, `${BUNDLED_I18N_CLI_MAJOR + 1}.0.0`), /newest create-gco-app/],
    [
      'that does not load',
      async () => {
        await installOtherI18nCli();
        await rm(path.join(tmpDir, 'node_modules', I18N_CLI, 'dist'), { recursive: true });
      },
      /cannot be loaded.*Delete the project's `node_modules`, run `pnpm install`/s,
    ],
  ])('refuses an installed i18n-cli %s, with nothing written', async (_label, install, refusal) => {
    await addComponent('worker', 'api', { projectRoot: tmpDir });
    await install();
    const before = await treeOf(tmpDir);

    await expect(addComponent('website', 'docs', { projectRoot: tmpDir })).rejects.toThrow(refusal);
    await expect(addI18n('api', { projectRoot: tmpDir })).rejects.toThrow(refusal);
    expect(await treeOf(tmpDir)).toEqual(before);
  }, 240_000);

  it('refuses an installed i18n-cli below a floor raised inside its major, naming the catalog entry to set', async () => {
    const raised = `${BUNDLED_I18N_CLI_MAJOR}.999.1`;
    await installOtherI18nCli();
    const before = await treeOf(tmpDir);

    const floors: Record<string, string> = NEEDED_FLOORS;
    const floor = NEEDED_FLOORS[I18N_CLI]!;
    floors[I18N_CLI] = raised;
    try {
      await expect(addComponent('website', 'docs', { projectRoot: tmpDir })).rejects.toThrow(
        `Set its entry in the catalog of ${path.join(tmpDir, 'pnpm-workspace.yaml')} to ${raised} or later`,
      );
    } finally {
      floors[I18N_CLI] = floor;
    }
    expect(await treeOf(tmpDir)).toEqual(before);
  });
});

describe('add website refuses before its first write, keeping the first website\'s ignored build output', () => {
  // When the project is a git repository's top directory, the rollback leaves ignored paths as they are, so only a
  // refusal before the first write keeps the first website's ignored `dist/`, which adding a second one removes. One
  // row per check `addComponent` makes before it writes that a second website can reach.
  const cases: {
    check: string;
    trigger?: () => Promise<void>;
    name?: string;
    options?: Parameters<typeof addComponent>[2];
    refusal: RegExp;
  }[] = [
    {
      check: 'the project check',
      trigger: async () => {
        await addDatabase('d1', 'analytics', { projectRoot: tmpDir });
        await rm(path.join(tmpDir, 'edge', 'd1', 'analytics'), { recursive: true });
      },
      refusal: /records path "edge\/d1\/analytics", which is not a directory/,
    },
    {
      check: 'the i18n spec shape',
      trigger: async () => {
        const specPath = path.join(tmpDir, '.gco.spec.json');
        const spec = JSON.parse(await readText(specPath)) as Record<string, unknown>;
        await writeFile(
          specPath,
          JSON.stringify({ ...spec, i18n: { defaultLocale: 'en', locales: ['en', 'de'] } }, null, 2),
          'utf-8',
        );
      },
      refusal: /has an `i18n` block of the `locales` shape/,
    },
    {
      check: 'the unique name',
      trigger: async () => {
        await addComponent('worker', 'docs', { projectRoot: tmpDir, databases: [] });
      },
      refusal: /a component name is unique across types/,
    },
    {
      check: 'the Worker name length',
      name: 'd'.repeat(60),
      refusal: /Cloudflare allows 63/,
    },
    {
      check: 'the reserved route names',
      name: 'server',
      refusal: /Component name "server" is reserved/,
    },
    {
      check: 'the component path on disk',
      trigger: async () => {
        await mkdir(path.join(tmpDir, 'website', 'docs'));
      },
      refusal: /already exists on disk at website\/docs/,
    },
    {
      check: 'the database bindings',
      options: { databases: ['main'] },
      refusal: /cannot bind databases/,
    },
    {
      check: 'the dependency overrides',
      trigger: async () => {
        const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
        const workspace = parseYaml(await readText(wsPath)) as Record<string, unknown>;
        await writeFile(wsPath, stringifyYaml({ ...workspace, overrides: ['not-a-map'] }), 'utf-8');
      },
      refusal: /`overrides` is not a mapping/,
    },
    {
      check: 'the peer allowances',
      trigger: async () => {
        const wsPath = path.join(tmpDir, 'pnpm-workspace.yaml');
        const workspace = parseYaml(await readText(wsPath)) as Record<string, unknown>;
        await writeFile(wsPath, stringifyYaml({ ...workspace, peerDependencyRules: ['not-a-map'] }), 'utf-8');
      },
      refusal: /`peerDependencyRules` is not a mapping/,
    },
    {
      check: 'the workflow files',
      trigger: async () => {
        await mkdir(path.join(tmpDir, '.github', 'workflows'), { recursive: true });
        await writeFile(path.join(tmpDir, '.github', 'workflows', 'website-docs-ci.yml'), 'name: ours\n', 'utf-8');
      },
      refusal: /website-docs-ci\.yml is not marked as generated by create-gco-app/,
    },
    {
      check: 'the catalog',
      trigger: async () => {
        await editCatalog((catalog) => {
          catalog['vitest'] = `^${Number(catalog['vitest']!.split('.')[0]) - 1}.0.0`;
        });
      },
      refusal: /Nothing was changed/,
    },
    {
      check: 'the i18n preflight (gco-devkit#1385)',
      trigger: async () => {
        await installAtRoot('@galanov-and-co/i18n', '2.0.0');
      },
      refusal: /nothing was changed.*installed 2\.0\.0; gco-i18n .* compiles for/s,
    },
  ];

  it.each(cases)('refuses on $check', async ({ trigger, name = 'docs', options = {}, refusal }) => {
    await addComponent('website', 'main', { projectRoot: tmpDir });
    const builtPage = path.join(tmpDir, 'website', 'main', 'dist', 'index.html');
    await mkdir(path.dirname(builtPage), { recursive: true });
    await writeFile(builtPage, '<html></html>\n', 'utf-8');
    execFileSync('git', ['init', '-q'], { cwd: tmpDir });
    execFileSync('git', ['check-ignore', '-q', path.relative(tmpDir, builtPage)], { cwd: tmpDir });
    await trigger?.();

    await expect(addComponent('website', name, { ...options, projectRoot: tmpDir })).rejects.toThrow(refusal);
    expect(existsSync(builtPage)).toBe(true);
  }, 240_000);
});

describe('ensureDockerIgnoreEntries — the root .dockerignore entries a worker image needs', () => {
  const file = (): string => path.join(tmpDir, '.dockerignore');

  it('writes each missing entry into a file that lacks them and returns it', async () => {
    const before = '# Dependencies (installed inside container)\nnode_modules/\n\ndist/\n.wrangler/';
    await writeFile(file(), before, 'utf-8');

    expect(await ensureDockerIgnoreEntries(tmpDir)).toEqual([
      '**/node_modules/',
      '**/.wrangler/',
      '**/.cloudflare/',
    ]);
    expect(await readText(file())).toBe(
      `${before}\n**/node_modules/\n**/.wrangler/\n**/.cloudflare/\n`,
    );
  });

  it('creates the file with every entry when the project has none', async () => {
    expect(existsSync(file())).toBe(false);

    expect(await ensureDockerIgnoreEntries(tmpDir)).toEqual([
      '**/node_modules/',
      '**/.wrangler/',
      '**/.cloudflare/',
    ]);
    expect(await readText(file())).toBe('**/node_modules/\n**/.wrangler/\n**/.cloudflare/\n');
  });

  it('writes only the entry that is missing', async () => {
    await writeFile(file(), '**/node_modules/\n**/.cloudflare/\n.wrangler/\n', 'utf-8');

    expect(await ensureDockerIgnoreEntries(tmpDir)).toEqual(['**/.wrangler/']);
    expect(await readText(file())).toBe(
      '**/node_modules/\n**/.cloudflare/\n.wrangler/\n**/.wrangler/\n',
    );
  });

  it('leaves a file that has them all unchanged', async () => {
    const before = 'dist/\n**/node_modules/\n  **/.wrangler/  \n**/.cloudflare/\n';
    await writeFile(file(), before, 'utf-8');

    expect(await ensureDockerIgnoreEntries(tmpDir)).toEqual([]);
    expect(await readText(file())).toBe(before);
  });

  it("matches the template's own entries, so a new project is left unchanged", async () => {
    await writeFile(file(), readFileSync(path.join(import.meta.dirname, '../templates/root/.dockerignore'), 'utf-8'), 'utf-8');

    expect(await ensureDockerIgnoreEntries(tmpDir)).toEqual([]);
  });
});

// create renders a licence entry in osv-scanner.toml for every first-party name in the scaffold catalog, and add never
// re-renders that file. A project created before a first-party package joined the catalog lacks its entry, so the add
// that writes the name into the catalog writes the entry too, in the place create would have rendered it.
describe("add writes the osv-scanner.toml licence entry of a first-party name it adds to the catalog", () => {
  const DO_SCHEDULER = '@galanov-and-co/do-scheduler';
  /** The entry as create renders it, from the blank line above it to the end of its `reason` line. */
  const entryIn = (ledger: string): string => {
    const start = ledger.indexOf(`\n[[PackageOverrides]]\nname = "${DO_SCHEDULER}"\n`);
    expect(start, `create rendered no ${DO_SCHEDULER} entry`).toBeGreaterThan(-1);
    return ledger.slice(start, ledger.indexOf('\n', ledger.indexOf('\nreason = ', start) + 1) + 1);
  };

  it.each([
    ['a project created before do-scheduler joined the scaffold catalog', true],
    ['a project created with it', false],
  ])('add durable-object on %s leaves the ledger create renders', async (_label, predatesDoScheduler) => {
    const dir = await seedProject();
    try {
      const ledgerPath = path.join(dir, 'osv-scanner.toml');
      const wsPath = path.join(dir, 'pnpm-workspace.yaml');
      const created = await readText(ledgerPath);
      if (predatesDoScheduler) {
        await writeFile(ledgerPath, created.replace(entryIn(created), ''), 'utf-8');
        const workspace = await readText(wsPath);
        const line = workspace.split('\n').find((l) => l.trimStart().startsWith(`'${DO_SCHEDULER}':`));
        expect(line, `create wrote no ${DO_SCHEDULER} catalog line`).toBeDefined();
        await writeFile(wsPath, workspace.replace(`${line!}\n`, ''), 'utf-8');
      }

      const catalogHolds = async (): Promise<boolean> =>
        DO_SCHEDULER in (parseYaml(await readText(wsPath)) as { catalog: Record<string, string> }).catalog;
      expect(await catalogHolds()).toBe(!predatesDoScheduler);

      await addDurableObject('tenant', { projectRoot: dir });

      // Non-vacuity: the host's package uses do-scheduler, so the add brings it into the catalog when it is missing.
      expect(await catalogHolds()).toBe(true);
      expect(await readText(ledgerPath)).toBe(created);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
