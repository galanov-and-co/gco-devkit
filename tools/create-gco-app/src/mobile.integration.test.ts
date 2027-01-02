/**
 * Scaffolder tests for the `mobile` (Expo/React Native) component type.
 *
 * Covers: path resolution, manifest write, template render output for BOTH the
 * `create` and `add` flows, compose opt-out, release-please
 * `node` entry, workspace membership, app-identity substitution, and the
 * silent-gate audit outcome (mobile stays components-array-driven — it does NOT
 * join the `hasComponentType` shape, so a mobile-only project emits no
 * OpenAPI package).
 */

import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { Linter } from 'eslint';
import localPlugin from '@galanov-and-co/eslint-rules';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';

// Isolation: createProject seeds the wiki when a checkout is reachable, and the
// GCO_WIKI_PATH fallback would point at the developer's REAL corpus. Unset it for
// the whole file (before the shared-scaffold beforeAll runs) so these scaffolds
// never pollute the authoritative wiki.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});
import { HEAVY_CI_GATE } from '../acceptance/harness/heavy-ci-gate.js';
import { createProject } from './create.js';
import { addComponent, resolveComponentPath } from './add.js';
import { rescaffoldComponentEta } from './scaffold/component.js';
import { getDependencySources } from './dependencies/sources.js';
import { syncProduct } from './i18n/product.js';
import { EXACT } from '../../../.github/actions/release-age-exceptions/release-age-exceptions.mjs';

const requireFromTest = createRequire(import.meta.url);

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readJson(filePath: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(filePath, 'utf-8')) as Record<string, unknown>;
}

async function readText(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8');
}

/**
 * Evaluate the rendered `app.config.ts` as Expo does, not its text: a config
 * that kept a literal value passes every substring check.
 */
async function evaluateAppConfig(appDir: string): Promise<Record<string, unknown>> {
  const source = await readText(path.join(appDir, 'app.config.ts'));
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
  });
  const compiled = path.join(appDir, 'app.config.test-eval.cjs');
  await writeFile(compiled, outputText, 'utf-8');
  return (createRequire(compiled)(compiled) as { default: Record<string, unknown> }).default;
}

/** The devkit checkout this test runs in: its packages are the ones `use-local-deps` links. */
const DEVKIT_CHECKOUT = path.join(import.meta.dirname, '..', '..', '..');

/** Rewrite every target in an `exports` map (or a bare `main`) to sit under `prefix`. */
function deepenTargets(value: unknown, prefix: string): unknown {
  if (typeof value === 'string') return value.replace(/^\.\//, `./${prefix}/`);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, target]) => [key, deepenTargets(target, prefix)]),
  );
}

/** Every target string in an `exports` map. */
function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(exportTargets);
}

/**
 * Link `name` into `appDir/node_modules` as `use-local-deps` does: a symlink to a
 * package in a fake devkit checkout OUTSIDE the workspace. The fake carries the
 * real package's `name`, `type` and `exports` keys, so Node accepts exactly the
 * entries the real package exports. Each target is moved two directories deeper
 * than the real one (`lib/deep/`), so a fixed-depth root guess cannot pass.
 * A package the devkit does not have (a product's own later addition) takes
 * `manifest` in place of the real one. `placement` puts it where pnpm can:
 * - `app`: a symlink in `appDir/node_modules` (pnpm's default isolated linker);
 * - `root-link`: a symlink in the workspace root's `node_modules` only
 *   (`dedupeDirectDeps: true` with the package also declared at the root);
 * - `root-hoisted`: a real folder in the root's `node_modules` only
 *   (`nodeLinker: hoisted`, registry install).
 * The layouts are the ones measured in gco-devkit#1276's review, and
 * measured the same on pnpm 12.27.0.
 * Returns the fake package's real root.
 */
async function linkFakeDevkitPackage(
  appDir: string,
  devkit: string,
  name: string,
  manifestOverride?: { name: string; exports: unknown },
  placement: Placement = 'app',
): Promise<string> {
  const short = name.split('/')[1] ?? name;
  const real =
    manifestOverride ??
    ((await readJson(path.join(DEVKIT_CHECKOUT, 'packages', short, 'package.json'))) as {
      name: string;
      type?: string;
      exports?: unknown;
      main?: string;
    });
  expect(real.name).toBe(name);
  const workspaceRoot = path.dirname(path.dirname(appDir));
  const root =
    placement === 'root-hoisted'
      ? path.join(workspaceRoot, 'node_modules', name)
      : path.join(devkit, 'packages', short);
  const manifest = {
    name: real.name,
    ...('type' in real && real.type ? { type: real.type } : {}),
    ...('main' in real && real.main ? { main: deepenTargets(real.main, 'lib/deep') } : {}),
    exports: deepenTargets(real.exports, 'lib/deep'),
  };
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest), 'utf-8');
  for (const target of exportTargets(manifest.exports)) {
    if (target.includes('*')) continue;
    const file = path.join(root, target);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '', 'utf-8');
  }
  if (placement !== 'root-hoisted') {
    const link = path.join(placement === 'app' ? appDir : workspaceRoot, 'node_modules', name);
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(root, link, 'dir');
  }
  return realpathSync(root);
}

type Placement = 'app' | 'root-link' | 'root-hoisted';

/**
 * Evaluate the rendered `metro.config.js` against a real Node resolver: every
 * `@galanov-and-co/*` runtime dependency in the rendered `package.json` is
 * symlinked into the app's `node_modules` from a fake devkit checkout outside
 * the workspace (`linkFakeDevkitPackage`), and the config's own `require` is a
 * real `createRequire` rooted at the app. Only `expo/metro-config` and
 * `uniwind/metro` are stubbed, to pass the config through. `extra` links a
 * product's own first-party package by its manifest. `placements` moves a
 * named dependency out of the app's `node_modules` (see `Placement`). Returns
 * the config's `watchFolders` and each linked package's real root.
 */
async function evaluateMetroConfig(
  appDir: string,
  deps: readonly string[],
  extra: readonly { name: string; exports: unknown }[] = [],
  placements: Readonly<Record<string, Placement>> = {},
): Promise<{ watchFolders: unknown; linkedRoots: Map<string, string> }> {
  const devkit = await mkdtemp(path.join(tmpdir(), 'cga-metro-devkit-'));
  tempDirs.push(devkit);
  const linkedRoots = new Map<string, string>();
  for (const name of deps) {
    linkedRoots.set(
      name,
      await linkFakeDevkitPackage(appDir, devkit, name, undefined, placements[name]),
    );
  }
  for (const manifest of extra) {
    linkedRoots.set(
      manifest.name,
      await linkFakeDevkitPackage(appDir, devkit, manifest.name, manifest),
    );
  }
  const configPath = path.join(appDir, 'metro.config.js');
  const appRequire = createRequire(configPath);
  const stubs: Record<string, unknown> = {
    'expo/metro-config': { getDefaultConfig: () => ({ resolver: {} }) },
    'uniwind/metro': { withUniwindConfig: (config: unknown) => config },
  };
  const configRequire = Object.assign(
    (id: string): unknown => (id in stubs ? stubs[id] : appRequire(id)),
    { resolve: appRequire.resolve },
  );
  const module = { exports: {} as { watchFolders?: unknown } };
  const source = await readText(configPath);
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- evaluating the rendered CommonJS config is the test
  const evaluate = new Function('require', 'module', '__dirname', source) as (
    req: typeof configRequire,
    mod: typeof module,
    dirname: string,
  ) => void;
  evaluate(configRequire, module, appDir);
  return { watchFolders: module.exports.watchFolders, linkedRoots };
}

/** Run the exact local rule the rendered mobile ESLint config enables. */
function lintUserStrings(source: string) {
  return new Linter().verify(
    source,
    {
      files: ['**/*.tsx'],
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
      plugins: { local: localPlugin },
      rules: { 'local/no-hardcoded-user-string': 'error' },
    },
    'src/app/index.tsx',
  );
}

function makeTargetDir(): string {
  return path.join(
    tmpdir(),
    `cga-mobile-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

/** JSX attributes `portfolio/rules/i18n.md` §2 classifies as user-facing. */
const USER_FACING_JSX_ATTRIBUTES: ReadonlySet<string> = new Set([
  'accessibilityHint',
  'accessibilityLabel',
  'alt',
  'aria-label',
  'placeholder',
  'title',
]);

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

// ─── Path resolution ─────────────────────────────────────────────────────────

describe('resolveComponentPath — mobile', () => {
  it('maps mobile/<name> two levels below the workspace root', () => {
    expect(resolveComponentPath('mobile', 'app')).toBe('mobile/app');
    expect(resolveComponentPath('mobile', 'driver')).toBe('mobile/driver');
  });
});

// ─── create flow ─────────────────────────────────────────────────────────────

describe('createProject — mobile component', () => {
  async function scaffoldMobileOnly(): Promise<string> {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    return targetDir;
  }

  it('writes the manifest entry with the mobile/<name> path and no db binding', async () => {
    const targetDir = await scaffoldMobileOnly();
    const spec = await readJson(path.join(targetDir, '.gco.spec.json'));
    const components = spec['components'] as {
      type: string;
      name: string;
      path: string;
      databases?: string[];
    }[];
    expect(components).toHaveLength(1);
    expect(components[0]).toEqual({ type: 'mobile', name: 'app', path: 'mobile/app' });
  });

  it('scaffolds the core template subtree', async () => {
    const targetDir = await scaffoldMobileOnly();
    const base = path.join(targetDir, 'mobile', 'app');
    for (const f of [
      'package.json',
      'app.config.ts',
      'tsconfig.json',
      'eslint.config.mjs',
      'prettier.config.cjs',
      'metro.config.js',
      'babel.config.js',
      'css.d.ts',
      'uniwind-env.d.ts',
      'expo-env.d.ts',
      '.env.example',
      '.gitignore',
      'assets/icon.png',
      'assets/splash-icon.png',
      'src/app/_layout.tsx',
      'src/app/index.tsx',
      'src/global.css',
      'src/utils/env.ts',
      'src/utils/i18n/bundled-faces.ts',
      'tests/line-height-floor.unit.test.ts',
      'tests/font-coverage.unit.test.ts',
    ]) {
      expect(await fileExists(path.join(base, f)), `missing: ${f}`).toBe(true);
    }
    // .eta extension is stripped; the raw template must NOT ship.
    expect(await fileExists(path.join(base, 'eslint.config.mjs.eta'))).toBe(false);
  });

  it('watches the real root of every linked first-party runtime package (gco-devkit#1274)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    // The `@galanov-and-co/*` packages the bundle imports, read from the rendered
    // package.json and linked from outside the workspace as `use-local-deps`
    // links them. A first-party runtime dependency the config does not watch
    // fails here. The first-party devDependencies are not linked: watching
    // them would throw, as they are not installed.
    const deps = Object.keys(
      (await readJson(path.join(appDir, 'package.json')))['dependencies'] as Record<string, string>,
    ).filter((name) => name.startsWith('@galanov-and-co/'));
    expect(deps).toEqual(['@galanov-and-co/i18n', '@galanov-and-co/openapi-toolkit']);
    const { watchFolders, linkedRoots } = await evaluateMetroConfig(appDir, deps);
    expect(watchFolders).toEqual([targetDir, ...deps.map((name) => linkedRoots.get(name))]);
  });

  it('watches a first-party runtime package the product adds after scaffolding (gco-devkit#1274)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const pkgPath = path.join(appDir, 'package.json');
    const pkg = await readJson(pkgPath);
    const added = '@galanov-and-co/product-later-client';
    pkg['dependencies'] = {
      ...(pkg['dependencies'] as Record<string, string>),
      [added]: 'link:../x',
    };
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2), 'utf-8');
    const deps = ['@galanov-and-co/i18n', '@galanov-and-co/openapi-toolkit'];
    const { watchFolders, linkedRoots } = await evaluateMetroConfig(appDir, deps, [
      { name: added, exports: { './client': './dist/client.js' } },
    ]);
    expect(watchFolders).toEqual([
      targetDir,
      ...[...deps, added].map((name) => linkedRoots.get(name)),
    ]);
  });

  it.each([
    { placement: 'root-link', layout: 'dedupeDirectDeps: true' },
    { placement: 'root-hoisted', layout: 'nodeLinker: hoisted' },
  ] as const)(
    'watches a first-party package installed only in the root store, $placement ($layout) (gco-devkit#1274)',
    async ({ placement }) => {
      const targetDir = await scaffoldMobileOnly();
      const appDir = path.join(targetDir, 'mobile', 'app');
      const deps = ['@galanov-and-co/i18n', '@galanov-and-co/openapi-toolkit'];
      const { watchFolders, linkedRoots } = await evaluateMetroConfig(appDir, deps, [], {
        '@galanov-and-co/openapi-toolkit': placement,
      });
      expect(watchFolders).toEqual([targetDir, ...deps.map((name) => linkedRoots.get(name))]);
    },
  );

  it('prefers the app store when both stores hold the package (gco-devkit#1274)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const toolkit = '@galanov-and-co/openapi-toolkit';
    // An app-level link while the root holds a registry copy: two real paths.
    // Metro resolves the app's copy first, so that is the one to watch.
    const rootCopy = await linkFakeDevkitPackage(appDir, '', toolkit, undefined, 'root-hoisted');
    const deps = ['@galanov-and-co/i18n', toolkit];
    const { watchFolders, linkedRoots } = await evaluateMetroConfig(appDir, deps);
    expect(linkedRoots.get(toolkit)).not.toBe(rootCopy);
    expect(watchFolders).toEqual([targetDir, ...deps.map((name) => linkedRoots.get(name))]);
  });

  it('refuses a first-party dependency that is not installed (gco-devkit#1274)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const pkgPath = path.join(appDir, 'package.json');
    const pkg = await readJson(pkgPath);
    pkg['dependencies'] = {
      ...(pkg['dependencies'] as Record<string, string>),
      '@galanov-and-co/not-installed': 'catalog:',
    };
    await writeFile(pkgPath, JSON.stringify(pkg, null, 2), 'utf-8');
    await expect(
      evaluateMetroConfig(appDir, ['@galanov-and-co/i18n', '@galanov-and-co/openapi-toolkit']),
    ).rejects.toThrow('@galanov-and-co/not-installed is in dependencies but not installed');
  });

  it('joins the pnpm workspace as a package member', async () => {
    const targetDir = await scaffoldMobileOnly();
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      packages: string[];
      catalog?: Record<string, string>;
      catalogs?: Record<string, Record<string, string>>;
      allowBuilds?: Record<string, boolean>;
    };
    expect(ws.packages).toContain('mobile/app');
    // THE MEMBERSHIP OF BOTH NAMED CATALOGS, WRITTEN OUT INDEPENDENTLY.
    //
    // This assertion used to read
    //
    //     const source = (await getDependencySources()).catalogs['mobile'];
    //     expect(ws.catalogs?.['mobile']).toEqual(source);
    //
    // and called itself drift-free because it re-derived its expectation from the
    // same file the scaffolder renders from. Both sides moved together, so it
    // could not fail: it asserted that the renderer copies a literal, which is
    // the one property no bump can break. It is the shape
    // `devkit/how-to/update-acceptance-suite.md` calls the false-confidence trap.
    //
    // The split makes the vacuity worse rather than exposing it, which is why it
    // is written out here rather than repointed. `catalogs.mobile` still EXISTS
    // after the split — it holds the free entries — so both sides of the old
    // comparison would have resolved to that catalog and it would have kept
    // passing while silently narrowing its guarantee from 30 entries to 6. It
    // would NOT have become `undefined === undefined`, and a repair that assumed
    // so would repoint both sides at `catalogs.expo` and lose the mobile half
    // entirely.
    //
    // So: the KEY SETS are written by hand, because membership is the property
    // under test and a hand-written set is the only thing that can disagree with
    // the source. The VALUES are deliberately not — `bundled-natives.test.ts`
    // owns those against the installed SDK, and restating them here would be the
    // second drifting copy this whole design exists to remove.
    const EXPECTED_EXPO_CATALOG = [
      '@expo/html-elements',
      '@sentry/cli',
      '@sentry/react-native',
      'babel-preset-expo',
      'eslint-config-expo',
      'expo',
      'expo-constants',
      'expo-file-system',
      'expo-linking',
      'expo-localization',
      'expo-router',
      'expo-splash-screen',
      'expo-status-bar',
      'expo-system-ui',
      'expo-updates',
      'jest-expo',
      'react',
      'react-dom',
      'react-native',
      'react-native-reanimated',
      'react-native-safe-area-context',
      'react-native-screens',
      'react-native-svg',
      'react-native-web',
      'react-native-worklets',
      'test-renderer',
    ];
    const EXPECTED_MOBILE_CATALOG = [
      '@eslint/js',
      '@react-native/jest-preset',
      '@react-native/metro-config',
      '@testing-library/react-native',
      '@types/jest',
      'eslint',
      'jest',
    ];

    expect(
      Object.keys(ws.catalogs?.['expo'] ?? {}).sort(),
      'catalog:expo is the set the pinned SDK owns — every entry is derivable from ' +
        'the installed expo by R1-R5, and nothing else may be parked in it',
    ).toEqual(EXPECTED_EXPO_CATALOG);
    expect(
      Object.keys(ws.catalogs?.['mobile'] ?? {}).sort(),
      'catalog:mobile is the set the mobile app needs and Expo does NOT decide — ' +
        'nothing derivable from the pinned SDK belongs here',
    ).toEqual(EXPECTED_MOBILE_CATALOG);
    // The two are disjoint, and neither may absorb the other. Asserting the key
    // sets separately does not say this on its own: both lists above could have
    // named the same package and each assertion would still pass.
    expect(
      EXPECTED_EXPO_CATALOG.filter((name) => EXPECTED_MOBILE_CATALOG.includes(name)),
      'a package has exactly one version owner, so the two catalogs are disjoint',
    ).toEqual([]);
    // `@types/react` moved OUT of the named catalogs and into the default one,
    // which is what makes it a workspace singleton: `^19.2.14` resolves to a
    // version satisfying Expo's `~19.2.4`, react-native's `^19.1.1` and the
    // website simultaneously.
    expect(ws.catalog?.['@types/react'], '@types/react is a workspace singleton').toBeDefined();
    for (const named of ['expo', 'mobile']) {
      expect(
        ws.catalogs?.[named]?.['@types/react'],
        `@types/react must not be re-declared in catalog:${named}`,
      ).toBeUndefined();
    }
    // Then pin the one invariant that is a RULE, not a version: the mobile catalog
    // stays on ESLint 9, deliberately BELOW the default catalog's ESLint 10
    // (the eslint-plugin-import that eslint-config-expo depends on peers eslint
    // only up to ^9 — portfolio/rules/mobile/code-quality.md §1). Survives 9.x
    // patch bumps; fails a stealth bump to 10, which must be a deliberate rule
    // change. `@eslint/js` carries the same pin and must be declared beside it:
    // without its own entry the mobile importer dedupes onto the website's
    // ESLint 10 copy.
    for (const pinned of ['eslint', '@eslint/js']) {
      expect(
        ws.catalogs?.['mobile']?.[pinned],
        `mobile catalog must stay on ESLint 9 for ${pinned}`,
      ).toMatch(/^[\^~]?9\./);
      expect(
        ws.catalogs?.['mobile']?.[pinned],
        `mobile ${pinned} must diverge from the default catalog (ESLint 10)`,
      ).not.toBe(ws.catalog?.[pinned]);
    }
    // unrs-resolver (transitive of eslint-config-expo) is build-approved so
    // `pnpm install` doesn't stall on an unapproved native build.
    expect(ws.allowBuilds?.['unrs-resolver']).toBe(true);
    // Jest 30's jest-haste-map pulls in @parcel/watcher, whose install script
    // is a from-source fallback beside its prebuilt optional binaries. It is
    // decided (off) so pnpm does not fail the install on an unreviewed build.
    expect(ws.allowBuilds?.['@parcel/watcher']).toBe(false);
    // The gluestack bake-in adds react-native-reanimated 4 + its worklets
    // runtime as native builds (they drive gluestack's Overlay/Toast
    // animation). Both are build-approved for the same reason, and ride the
    // frozen `mobile` catalog with the other Expo-SDK-coupled native modules.
    expect(ws.allowBuilds?.['react-native-reanimated']).toBe(true);
    expect(ws.allowBuilds?.['react-native-worklets']).toBe(true);
    expect(ws.catalogs?.['expo']?.['react-native-reanimated']).toBeTruthy();
    expect(ws.catalogs?.['expo']?.['react-native-worklets']).toBeTruthy();
    // react-native-svg is prebuilt (no allowBuilds needed) but is Expo-SDK
    // coupled, so it also rides the frozen mobile catalog.
    expect(ws.catalogs?.['expo']?.['react-native-svg']).toBeTruthy();
  });

  it('gates the WHOLE tree — the exemption list is the first-party scope and exact security exemptions', async () => {
    const targetDir = await scaffoldMobileOnly();
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      minimumReleaseAge?: number;
      minimumReleaseAgeExclude?: string[];
      catalogs?: Record<string, Record<string, string>>;
    };
    // The 7-day supply-chain gate, in the integer-minutes form. pnpm accepts
    // duration STRINGS too and they are not equivalent to each other: "7 days"
    // is honoured while "10 years" is SILENTLY IGNORED and the gate goes off
    // entirely. Only the integer form is safe, so only the integer form ships.
    expect(ws.minimumReleaseAge).toBe(10080);

    // WRITTEN OUT, NOT DERIVED. The predecessor of this assertion compared the
    // rendered list against `getDependencySources().expoCoupledExemptions` — the
    // same value the template rendered from — so it tracked the derivation
    // instead of judging it, and would have stayed green through any change to
    // what the derivation emits. The list is one line now, which is precisely
    // when a literal is affordable and a derived expectation is indefensible.
    // Every other entry is a security exemption (tech-stack.md §4) in the one
    // form the release-age reader accepts, an exact `name@x.y.z`, which its
    // weekly cleanup removes, so none is named here.
    expect((ws.minimumReleaseAgeExclude ?? []).filter((entry) => !EXACT.test(entry))).toEqual([
      '@galanov-and-co/*',
    ]);

    // The Expo family is GATED, not exempt. This is the whole change: the
    // publisher globs and exact names that used to sit here are gone, and an SDK
    // is adopted only once it is >= 8 days old — at which point its blessed
    // closure is mature and needs no exemption at all. Named individually so the
    // failure says which one came back rather than only that the list grew.
    const exclude = ws.minimumReleaseAgeExclude ?? [];
    for (const gone of [
      '@expo/*',
      '@react-native/*',
      'expo',
      'expo-*',
      'react-native',
      'react-native-reanimated',
      'react-native-safe-area-context',
      'react-native-screens',
      'react-native-svg',
      'react-native-web',
      'react-native-worklets',
      '@sentry/react-native',
      'babel-preset-expo',
      'eslint-config-expo',
      'jest-expo',
    ]) {
      expect(exclude, `${gone} must be GATED, not exempt`).not.toContain(gone);
    }
    // And no wildcard beyond the first-party scope, whatever its spelling — a
    // per-name check cannot see a newly invented glob.
    expect(exclude.filter((entry) => entry.includes('*'))).toEqual(['@galanov-and-co/*']);

    // The `expo` pin the scaffolded app receives is EXACT, never a range. A
    // range lets the SDK reach a patch that blesses natives other than the ones
    // pinned beside it, and `expo-doctor` goes red with no catalog edit — 57.0.8
    // moved react-native-screens; 57.0.9 moved react-native, -reanimated and
    // -worklets, and a fresh scaffold reported 19/20 checks, exit 1. An exact
    // pin used to need the exemption above to install at all; under the >= 8-day
    // adoption rule it does not.
    expect(
      ws.catalogs?.['expo']?.['expo'],
      'the scaffolded expo pin must be exact — a range lets the SDK outrun the natives pinned with it',
    ).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('emits NO compose service (first compose-opt-out type)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const compose = parseYaml(await readText(path.join(targetDir, 'compose.yaml'))) as {
      services?: Record<string, unknown>;
    };
    const services = compose.services ?? {};
    expect(Object.keys(services)).not.toContain('mobile-app');
    // mobile-only project → only traefik (no app service at all).
    expect(Object.keys(services).filter((k) => k.startsWith('mobile-'))).toEqual([]);
  });

  it('registers a release-please `node` package + 0.0.0 manifest entry', async () => {
    const targetDir = await scaffoldMobileOnly();
    const config = await readJson(path.join(targetDir, '.github', 'release-please-config.json'));
    const packages = config['packages'] as Record<
      string,
      { 'release-type': string; component: string }
    >;
    expect(packages['mobile/app']).toEqual({
      'release-type': 'node',
      component: 'mobile-app',
      'exclude-paths': ['mobile/app/tests', 'mobile/app/.maestro'],
    });

    const manifest = await readJson(path.join(targetDir, '.release-please-manifest.json'));
    expect(manifest['mobile/app']).toBe('0.0.0');
  });

  it('does NOT emit the OpenAPI package (mobile is a consumer, not a spec owner)', async () => {
    const targetDir = await scaffoldMobileOnly();
    expect(await fileExists(path.join(targetDir, 'packages', 'openapi'))).toBe(false);
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      packages: string[];
    };
    expect(ws.packages).not.toContain('packages/openapi');
  });

  it('substitutes app identity from org + project + component', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appConfig = await readText(path.join(targetDir, 'mobile', 'app', 'app.config.ts'));
    // Fixed co.galanov reverse-DNS root; org is not part of the id.
    expect(appConfig).toContain("bundleIdentifier: 'co.galanov.myproduct.app'");
    expect(appConfig).toContain("package: 'co.galanov.myproduct.app'");
    expect(appConfig).toContain("scheme: 'myproductapp'");
    expect(appConfig).toContain("name: 'app'");
    // Placeholder marker for gco-doctor.
    expect(appConfig).toContain('REPLACE_WITH_EAS_PROJECT_ID');
  });

  it('declares the export-compliance answer as a boolean, so App Store Connect never asks per build', async () => {
    const targetDir = await scaffoldMobileOnly();
    // EAS warns unless the value is a boolean.
    const config = (await evaluateAppConfig(path.join(targetDir, 'mobile', 'app'))) as {
      ios?: { infoPlist?: Record<string, unknown> };
    };
    expect(config.ios?.infoPlist?.['ITSAppUsesNonExemptEncryption']).toBe(false);
  });

  it('renders the ESLint composition (expo-deduped + defineConfig + eslint 9 catalog pin)', async () => {
    const targetDir = await scaffoldMobileOnly();
    const eslint = await readText(path.join(targetDir, 'mobile', 'app', 'eslint.config.mjs'));
    expect(eslint).toContain("import expoConfig from 'eslint-config-expo/flat.js'");
    expect(eslint).toContain('expoDeduped');
    expect(eslint).toContain('defineConfig');

    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    expect(pkg['name']).toBe('@mobile/app');
    expect(pkg['main']).toBe('expo-router/entry');
    const devDeps = pkg['devDependencies'] as Record<string, string>;
    expect(devDeps['eslint']).toBe('catalog:mobile');
    // Declared, not inherited. Without its own entry the mobile importer dedupes
    // onto the website's `@eslint/js: catalog:` at ^10.0.1 and
    // `@galanov-and-co/config-eslint`'s peer goes unmet against the ESLint 9 pin
    // beside it — a defect only a MULTI-COMPONENT scaffold exhibits, which is why
    // it survived here so long.
    expect(devDeps['@eslint/js']).toBe('catalog:mobile');
    expect(devDeps['eslint-plugin-import-x']).toBe('catalog:');
    expect(devDeps['eslint-plugin-import']).toBeUndefined();
    const deps = pkg['dependencies'] as Record<string, string>;
    expect(deps['expo']).toBe('catalog:expo');
    // Uniwind styling stack: the engine is a runtime dep; tailwindcss is the
    // build-time token compiler. Both ride the default (non-Expo-SDK) catalog.
    expect(deps['uniwind']).toBe('catalog:');
    expect(devDeps['tailwindcss']).toBe('catalog:');
  });

  it("declares jest-expo's required @react-native/jest-preset peer", async () => {
    const targetDir = await scaffoldMobileOnly();
    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    const devDeps = pkg['devDependencies'] as Record<string, string>;
    // jest-expo declares four peers and marks two of them optional (`expo`,
    // `react-server-dom-webpack`), leaving two NON-optional: `react-native`,
    // already a direct dependency of the emitted mobile package, and this one,
    // which nothing else declares. pnpm installs a missing peer by itself, at a
    // version it chooses; declared, the preset keeps the version checked below.
    expect(devDeps['jest-expo']).toBe('catalog:expo');
    expect(devDeps['@react-native/jest-preset']).toBe('catalog:mobile');

    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      catalog?: Record<string, string>;
      catalogs?: Record<string, Record<string, string>>;
    };
    // EXACTLY react-native's version, by the template's convention. What binds
    // the preset is the SDK's `jest-expo`, whose non-optional CARET peer
    // (`^0.88.1` on SDK 58) decides the preset's line; keeping it equal to
    // `react-native` keeps it on that line. `react-native` itself peered the
    // preset exactly only up to 0.86 (a tilde resolved to 0.86.3 against
    // react-native 0.86.2 and broke every scaffold's install under
    // `strictPeerDependencies`); from 0.87 it does not peer it at all. Renovate
    // never moves the preset in an app: the shared preset freezes it, and the
    // SDK upgrade moves it. So a react-native bump without this entry fails here,
    // not in a consumer's install.
    const reactNative = ws.catalogs?.['expo']?.['react-native'];
    expect(reactNative).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ws.catalogs?.['mobile']?.['@react-native/jest-preset']).toBe(reactNative);
    expect(ws.catalog?.['@react-native/jest-preset']).toBeUndefined();
  });

  it("declares @react-native/metro-config at react-native's own version", async () => {
    const targetDir = await scaffoldMobileOnly();
    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      catalogs?: Record<string, Record<string, string>>;
    };
    // react-native's community-cli-plugin peers it exactly and react-native-worklets peers it at `*`. Undeclared,
    // pnpm 12 installs the newest one for worklets and every mobile scaffold's install fails on the exact peer.
    expect((pkg['devDependencies'] as Record<string, string>)['@react-native/metro-config']).toBe('catalog:mobile');
    expect(ws.catalogs?.['mobile']?.['@react-native/metro-config']).toBe(ws.catalogs?.['expo']?.['react-native']);
  });

  it('declares @sentry/cli, which the release build’s Sentry upload looks for from the app', async () => {
    const targetDir = await scaffoldMobileOnly();
    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    const devDeps = pkg['devDependencies'] as Record<string, string>;
    // @sentry/react-native 7.11 found the CLI from the app directory, where
    // pnpm's isolated layout keeps a dependency of `@sentry/react-native` out of
    // reach, so undeclared, both EAS release uploads failed (gco-devkit#982).
    // On 8.28.0, the pinned release, every upload step resolves it from
    // `@sentry/react-native`'s own location, and the Gradle task falls back to
    // `<app>/node_modules/@sentry/cli`. The declaration stays until a release
    // build's upload is exercised without it (gco-devkit#1350). The run tier's
    // `build:sentry-cli:positive` runs the CLI from an installed scaffold.
    expect(devDeps['@sentry/cli']).toBe('catalog:expo');
    expect(pkg['dependencies']).not.toHaveProperty('@sentry/cli');

    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      catalog?: Record<string, string>;
      catalogs?: Record<string, Record<string, string>>;
      allowBuilds?: Record<string, boolean>;
    };
    // EXACT: `@sentry/react-native` pins it exactly (rule R4), and the emitted
    // `deps:expo-catalog:check` compares this spec with that pin.
    expect(ws.catalogs?.['expo']?.['@sentry/cli']).toMatch(/^\d+\.\d+\.\d+$/);
    expect(ws.catalog?.['@sentry/cli']).toBeUndefined();
    // Its postinstall (`scripts/install.js`) stays approved: declaring the
    // package directly does not change which build scripts pnpm may run.
    expect(ws.allowBuilds?.['@sentry/cli']).toBe(true);
  });

  it('transforms the published ESM i18n package and the openapi-toolkit client source in both Jest suites', async () => {
    const targetDir = await scaffoldMobileOnly();
    const mobileDir = path.join(targetDir, 'mobile', 'app');
    const base = await readText(path.join(mobileDir, 'jest.base.config.cjs'));

    const allowlist = /node_modules\/\(\?!\(([^)]*)\)\)/.exec(base)?.[1]?.split('|');
    // The toolkit's client ships as TypeScript source, and every generated client imports it.
    expect(allowlist?.filter((entry) => entry.startsWith('@galanov-and-co'))).toEqual([
      '@galanov-and-co/i18n',
      '@galanov-and-co/openapi-toolkit',
    ]);
    // ESM-only, and imported by `react-native-svg/css`.
    expect(allowlist).toEqual(
      expect.arrayContaining([
        'css-select',
        'css-what',
        'boolbase',
        'dom-serializer',
        'domelementtype',
        'domhandler',
        'domutils',
        'entities',
        'nth-check',
      ]),
    );

    for (const configName of ['jest.unit.config.js', 'jest.integration.config.js']) {
      const config = await readText(path.join(mobileDir, configName));
      expect(config.match(/require\('\.\/jest\.base\.config\.cjs'\)/g)).toHaveLength(1);
      expect(config.match(/\.\.\.base,/g)).toHaveLength(1);
    }
  });

  it('catalogues uniwind in the default (non-Expo-SDK) catalog', async () => {
    const targetDir = await scaffoldMobileOnly();
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      catalog?: Record<string, string>;
      catalogs?: Record<string, Record<string, string>>;
    };
    // Uniwind + tailwindcss are NOT Expo-SDK-coupled — they ride the default
    // catalog (normal Renovate cadence), not the frozen `mobile` catalog.
    expect(ws.catalog?.['uniwind']).toBeDefined();
    expect(ws.catalog?.['tailwindcss']).toBeDefined();
    expect(ws.catalogs?.['mobile']?.['uniwind']).toBeUndefined();
  });

  // ─── i18n ──────────────────────────────────────────────────────────────────

  it('pins expo-localization on a TILDE in the SDK-frozen catalog', async () => {
    const targetDir = await scaffoldMobileOnly();
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      catalog?: Record<string, string>;
      catalogs?: Record<string, Record<string, string>>;
    };
    // A caret admits 58.x minors ABOVE the version bundledNativeModules
    // blesses, which is exactly what turns `expo-doctor` red. Every native
    // sibling in this catalog is a tilde or an exact pin for that reason.
    expect(ws.catalogs?.['expo']?.['expo-localization']).toBe('~58.0.5');
    expect(ws.catalog?.['expo-localization']).toBeUndefined();
  });

  it('runs on the shared message runtime, not i18next', async () => {
    const targetDir = await scaffoldMobileOnly();
    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    const deps = pkg['dependencies'] as Record<string, string>;
    const devDeps = pkg['devDependencies'] as Record<string, string>;
    expect(deps['@galanov-and-co/i18n']).toBe('catalog:');
    // `i18n:sync` runs the product's own tool, so the version that builds the
    // catalogs is the one the lockfile pins.
    expect(devDeps['@galanov-and-co/i18n-cli']).toBe('catalog:');
    // The language choice persists in the app's document directory.
    expect(deps['expo-file-system']).toBe('catalog:expo');
    for (const gone of ['i18next', 'react-i18next']) {
      expect(deps[gone], `${gone} is no longer the mobile runtime`).toBeUndefined();
      expect(devDeps[gone]).toBeUndefined();
    }
  });

  it('builds the catalogs before every script that reads them', async () => {
    const targetDir = await scaffoldMobileOnly();
    const pkg = await readJson(path.join(targetDir, 'mobile', 'app', 'package.json'));
    const scripts = pkg['scripts'] as Record<string, string>;
    // The component sits two levels below the product root, where `i18n/` is, and syncs itself alone.
    expect(scripts['i18n:sync']).toBe('gco-i18n sync --root ../.. --component app');
    // EAS prebuilds before its post-install hook, so the sync runs in the pre-install hook, which installs first: nothing is installed there yet.
    // The registry credential is written before that install (gco-devkit#977).
    expect(scripts['eas-build-pre-install']).toBe(
      'node tools/eas-registry-auth.mjs && pnpm install --frozen-lockfile && pnpm i18n:sync',
    );
    expect(scripts['eas-build-post-install']).toBeUndefined();
    for (const name of ['dev', 'ios', 'android', 'lint:tsc', 'test:unit', 'test:integration']) {
      expect(scripts[name], `${name} must sync first`).toMatch(/^pnpm i18n:sync && /);
    }
    // Not a lifecycle hook: an install must not rewrite tracked files.
    expect(scripts['postinstall']).toBeUndefined();
  });

  it('gates expo-localization and the persistence module alike', async () => {
    const targetDir = await scaffoldMobileOnly();
    const ws = parseYaml(await readText(path.join(targetDir, 'pnpm-workspace.yaml'))) as {
      minimumReleaseAgeExclude?: string[];
    };
    const exclude = ws.minimumReleaseAgeExclude ?? [];
    // There is no `expo-*` publisher glob: the Expo-published half of the i18n
    // stack is gated exactly like the rest of the tree, which is what makes the
    // buffer mean anything.
    expect(exclude, 'the expo-* publisher glob is gone').not.toContain('expo-*');
    for (const gated of ['expo-localization', 'expo-file-system']) {
      expect(exclude, `${gated} must be gated`).not.toContain(gated);
    }
  });

  it('declares the languages to the OS from what gco-i18n sync writes', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const appConfig = await readText(path.join(appDir, 'app.config.ts'));
    // `ios/` and `android/` are CNG output and are never committed, so this is
    // the ONLY declaration point the OS ever sees. A language in the JS bundle and
    // absent here is a language the OS will never offer the app in.
    expect(appConfig).toContain("import expoLocales from './expo-locales.json';");
    expect(appConfig).toContain('supportedLocales: expoLocales.supportedLocales');
    expect(appConfig).toContain('locales: expoLocales.locales');
    // With either flag expo-localization forces the layout to the DEVICE language
    // on every launch, over the language the user picked in the app.
    expect(appConfig).not.toMatch(/\b(?:supportsRTL|forcesRTL)\s*:/);

    const expoLocales = (await readJson(path.join(appDir, 'expo-locales.json'))) as {
      supportedLocales: string[];
      locales: Record<string, unknown>;
    };
    const { USER_FACING_LOCALES } = (await import(
      path.join(appDir, 'src', 'utils', 'i18n', 'locales.ts')
    )) as { USER_FACING_LOCALES: readonly string[] };
    expect(USER_FACING_LOCALES).toContain('en');
    expect(USER_FACING_LOCALES.length).toBeGreaterThan(1);
    // The OS is offered every user-facing language and no pseudo-locale.
    expect([...expoLocales.supportedLocales].sort()).toEqual([...USER_FACING_LOCALES].sort());
    // The template's en.json carries no `native.*` key (a verbatim template
    // cannot carry the app's name), so there are no OS strings yet.
    expect(expoLocales.locales).toEqual({});
  });

  it('gives the OS the strings a product adds as native.* keys', async () => {
    // The template's en.json carries no `native.*` key: a verbatim template
    // cannot carry the app's name. A product that adds one must reach the OS
    // with no edit to `app.config.ts`, so add one here and evaluate the config.
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const enPath = path.join(targetDir, 'i18n', 'en.json');
    const en = await readJson(enPath);
    en['native.ios.CFBundleDisplayName'] = {
      message: 'Acme Rides',
      context: "The app's name under its icon on the iOS home screen.",
    };
    en['native.android.app_name'] = {
      message: 'Acme Rides',
      context: "The app's name under its icon on the Android launcher.",
    };
    await writeFile(enPath, `${JSON.stringify(en, null, 2)}\n`, 'utf-8');
    syncProduct(targetDir);

    // A config that kept a literal `locales: {}` passes every substring check.
    const config = await evaluateAppConfig(appDir);

    const expoLocales = (await readJson(path.join(appDir, 'expo-locales.json'))) as {
      supportedLocales: string[];
    };
    expect(expoLocales.supportedLocales).toContain('en');
    expect(config['locales']).toEqual(
      Object.fromEntries(
        expoLocales.supportedLocales.map((tag) => [tag, `./native-strings/${tag}.json`]),
      ),
    );
    const plugins = config['plugins'] as unknown[];
    const localization = plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-localization',
    ) as [string, { supportedLocales: string[] }];
    expect(localization[1].supportedLocales).toEqual(expoLocales.supportedLocales);

    // Every file the config names exists, and English carries the new strings.
    for (const file of Object.values(config['locales'] as Record<string, string>)) {
      expect(await fileExists(path.join(appDir, file)), `${file} is missing`).toBe(true);
    }
    expect(await readJson(path.join(appDir, 'native-strings', 'en.json'))).toEqual({
      android: { app_name: 'Acme Rides' },
      ios: { CFBundleDisplayName: 'Acme Rides' },
    });
  });

  it('holds every file gco-i18n sync owns, and ships none of them itself', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const committed = [
      'src/utils/i18n/locales.ts',
      'src/utils/i18n/messages.d.ts',
      'src/utils/i18n/catalogs.ts',
      'src/utils/i18n/intl-data.ts',
      'expo-locales.json',
    ];
    for (const file of committed) {
      expect(await fileExists(path.join(appDir, file)), `sync did not write ${file}`).toBe(true);
    }
    // Built, one per language: the English one stands for them here.
    const en = await readJson(path.join(appDir, 'src', 'utils', 'i18n', 'catalogs', 'en.json'));
    expect(en['app.home.title']).toBeDefined();

    // The template must not ship a file sync writes, or a re-render would
    // overwrite the product's languages with the template's.
    const templateDir = path.join(import.meta.dirname, '..', 'templates', 'components', 'mobile');
    for (const file of committed) {
      for (const shipped of [file, `${file}.eta`]) {
        expect(await fileExists(path.join(templateDir, shipped)), `template ships ${shipped}`).toBe(
          false,
        );
      }
    }
    // The pre-sync per-component catalogs are gone.
    expect(await fileExists(path.join(appDir, 'messages'))).toBe(false);

    // A formatter's rewrite of a sync output reads as a hand edit to `check`, so
    // prettier skips them; the built dirs are never committed.
    const prettierignore = await readText(path.join(appDir, '.prettierignore'));
    for (const file of committed) expect(prettierignore).toContain(`/${file}`);
    const gitignore = await readText(path.join(appDir, '.gitignore'));
    for (const dir of ['/src/utils/i18n/catalogs/', '/native-strings/']) {
      expect(gitignore).toContain(dir);
    }
  });

  it('never re-renders a file gco-i18n sync owns', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const owned = path.join(appDir, 'expo-locales.json');
    const product = '{"supportedLocales":["en","de"],"locales":{}}\n';
    await writeFile(owned, product, 'utf-8');

    // `rescaffoldComponentEta` overwrites every `.eta`-derived file wholesale.
    // A file sync owns is the product's languages, and no binding change owns it.
    const component = { name: 'app', type: 'mobile' as const, path: 'mobile/app' };
    await rescaffoldComponentEta(targetDir, component, {
      projectName: 'my-product',
      org: 'galanov-and-co',
      orgRepo: 'galanov-and-co',
      domain: 'my-product.dev',
      // Required since the website-base batch: an omitted graph used to
      // default to `[]` at the call sites, which silently selected the
      // multi-website branch. This project has no website, so `[]` is the
      // truthful value rather than a placeholder.
      components: [],
      componentName: 'app',
      componentPath: 'mobile/app',
      dependencies: await getDependencySources(),
    });

    expect(await readText(owned)).toBe(product);
    // Prove the re-render actually ran, or the assertion above is satisfied by a
    // no-op: `app.config.ts` is `.eta`-derived, so a re-render rewrites it.
    await writeFile(path.join(appDir, 'app.config.ts'), '// stale\n', 'utf-8');
    await rescaffoldComponentEta(targetDir, component, {
      projectName: 'my-product',
      org: 'galanov-and-co',
      orgRepo: 'galanov-and-co',
      domain: 'my-product.dev',
      components: [],
      componentName: 'app',
      componentPath: 'mobile/app',
      dependencies: await getDependencySources(),
    });
    expect(await readText(path.join(appDir, 'app.config.ts'))).toContain('expoLocales');
    expect(await readText(owned)).toBe(product);
  });

  it('leaves no user-facing string literal in the welcome screen', async () => {
    const targetDir = await scaffoldMobileOnly();
    const screen = await readText(path.join(targetDir, 'mobile', 'app', 'src', 'app', 'index.tsx'));
    // The screen's language button lives in `LanguageTrigger`, which it renders.
    const trigger = await readText(
      path.join(targetDir, 'mobile', 'app', 'src', 'utils', 'i18n', 'language-trigger.tsx'),
    );

    // i18n.md §2: every user-facing string resolves through the catalog. PARSE
    // the screen; do not grep it. A `not.toContain('>Welcome<')` needle passes
    // on the very drift it guards (mobile/testing.md §5) — the pre-i18n body
    // read `Edit <Text …>src/app/index.tsx</Text> to get started.`, whose
    // trailing fragment is `> to get started.`: a SPACE after the `>`, which no
    // `>to get started<` needle can ever match. Asserting on the JSX text nodes
    // themselves also covers copy this template does not carry yet, which is
    // what "no user-facing string literal" is about.
    const literals: string[] = [];
    const catalogKeys: string[] = [];
    // The elements each file renders, from the parsed tree: a commented-out
    // `<LanguageTrigger />` is trivia and is never walked.
    const rendered = new Map<string, string[]>();
    let file = '';
    const visit = (node: ts.Node): void => {
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        rendered.get(file)?.push(node.tagName.getText());
      }
      if (ts.isJsxText(node) && node.text.trim() !== '') {
        literals.push(node.text.trim());
      }
      // The catalog lookups the screen actually performs, taken from the CALL
      // NODES. Comments are trivia and are never walked, so a body that stopped
      // rendering cannot contribute a key here.
      if (ts.isCallExpression(node) && node.expression.getText() === 't') {
        const [firstArg] = node.arguments;
        if (firstArg !== undefined && ts.isStringLiteralLike(firstArg)) {
          catalogKeys.push(firstArg.text);
        }
      }
      // i18n.md §2 counts these attributes as user-facing too. `testID` is
      // explicitly NOT one of them — it is developer-facing and must stay a
      // literal, which is what the E2E assertion hangs off.
      if (
        ts.isJsxAttribute(node) &&
        USER_FACING_JSX_ATTRIBUTES.has(node.name.getText()) &&
        node.initializer !== undefined &&
        ts.isStringLiteral(node.initializer)
      ) {
        literals.push(`${node.name.getText()}="${node.initializer.text}"`);
      }
      ts.forEachChild(node, visit);
    };
    for (const [name, text] of [
      ['index.tsx', screen],
      ['language-trigger.tsx', trigger],
    ] as const) {
      file = name;
      rendered.set(name, []);
      visit(
        ts.createSourceFile(
          name,
          text,
          ts.ScriptTarget.Latest,
          /* setParentNodes */ true,
          ts.ScriptKind.TSX,
        ),
      );
    }
    expect(rendered.get('index.tsx'), 'the welcome screen renders no language trigger').toContain(
      'LanguageTrigger',
    );
    expect(literals, 'welcome screen holds a user-facing string literal').toEqual([]);

    // …and every message it renders is actually looked up. Without these, a
    // screen that dropped a string entirely would satisfy the assertion above.
    // Asserted against the PARSED `t()` calls, not the raw text: a needle over
    // `screen` is satisfied by the key sitting in a COMMENT (mobile/testing.md
    // §5 — never a relation the drifted value still satisfies).
    for (const key of [
      'app.home.title',
      'app.home.body',
      'app.home.cta',
      'app.home.apiCaption',
      'app.picker.label',
    ]) {
      expect(catalogKeys, `screen does not resolve ${key} through the catalog`).toContain(key);
    }
    // The E2E assertion hangs off identity, not copy.
    expect(screen).toContain('testID="welcome-heading"');
  });

  it('enables literal user-string linting, while preserving its expression-form boundary', async () => {
    const targetDir = await scaffoldMobileOnly();
    const base = path.join(targetDir, 'mobile', 'app');
    const eslint = await readText(path.join(base, 'eslint.config.mjs'));
    const screen = await readText(path.join(base, 'src', 'app', 'index.tsx'));

    // The rule now comes from the shared config's mobile i18n set,
    // which the emitted config must pass its own plugin and platform to.
    expect(eslint).toMatch(/plugin: localPlugin,\s*platform: 'mobile'/);
    expect(eslint).toContain('...i18nRestrictedSyntax');

    // Seed a literal in the real welcome-screen example. This is the form the
    // syntactic rule promises to reject, and the named report proves the gate
    // did not merely load an unknown or inert rule.
    const cta = "{t('app.home.cta')}";
    expect(screen).toContain(cta);
    const literalSeed = screen.replace(cta, 'Start building');
    expect(lintUserStrings(literalSeed)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'local/no-hardcoded-user-string',
          messageId: 'hardcodedText',
        }),
      ]),
    );

    // The rule intentionally cannot decide whether an expression reaches a
    // catalog. Record the designed green bound in the same real example: both
    // an expression child and an expression-valued user-facing attribute pass.
    const expressionSeed = screen
      .replace(cta, "{'Start building'}")
      .replace('<Button>', "<Button accessibilityLabel={'Start building'}>");
    expect(lintUserStrings(expressionSeed)).toEqual([]);
  });

  it('loads the Intl polyfills first and each language’s data only when it is active', async () => {
    const targetDir = await scaffoldMobileOnly();
    const appDir = path.join(targetDir, 'mobile', 'app');
    const layout = await readText(path.join(appDir, 'src', 'app', '_layout.tsx'));

    const polyfill = "import '@galanov-and-co/i18n/polyfill/react-native';";
    const firstImport = /^import .*;$/m.exec(layout)?.[0];
    expect(firstImport, 'the polyfill is the first application import').toBe(polyfill);
    expect(layout).toContain("import '@formatjs/intl-datetimeformat/add-golden-tz.js';");
    // No language's data rides the startup path (the active language only).
    expect(layout).not.toMatch(/locale-data/);

    // `loadIntlData` (written by sync) registers it, and the provider calls it
    // before the capability assert for the language it activates.
    const intlData = await readText(path.join(appDir, 'src', 'utils', 'i18n', 'intl-data.ts'));
    expect(intlData).toMatch(/export function loadIntlData/);
    const modules = [
      ...intlData.matchAll(/require\('(@formatjs\/intl-[^']+\/locale-data\/[^']+\.js)'\)/g),
    ].map((match) => match[1]!);
    expect(modules.length).toBeGreaterThan(0);
    for (const moduleName of modules) {
      expect(() => requireFromTest.resolve(moduleName)).not.toThrow();
    }
    const provider = await readText(path.join(appDir, 'src', 'utils', 'i18n', 'provider.tsx'));
    const load = provider.indexOf('loadIntlData(');
    const assertion = provider.indexOf('assertIntlCapabilities(');
    expect(load).toBeGreaterThan(-1);
    expect(load).toBeLessThan(assertion);
  });

  it('refuses a spec of the old `locales` shape before writing a scaffold', async () => {
    const targetDir = makeTargetDir();
    await expect(
      createProject({
        projectName: 'old-shape-mobile',
        org: 'galanov-and-co',
        domain: 'example.test',
        targetDir,
        components: { mobile: ['app'] },
        databases: {},
        i18n: { defaultLocale: 'en', locales: ['en', 'de'] },
        install: false,
        git: false,
      }),
    ).rejects.toThrow(/`locales` shape/);
    expect(await fileExists(targetDir)).toBe(false);
  });
});

// ─── EAS registry credential (gco-devkit#977) ─────────────────────────────────
//
// On the EAS builder nothing gives the workspace-root install a credential for
// npm.pkg.github.com: pnpm reads auth from the root `.npmrc`, its `auth.ini` and
// `~/.npmrc`, and the scaffold keeps no auth line at the root. The pre-install hook
// runs `tools/eas-registry-auth.mjs` first, which writes one to the builder's
// `~/.npmrc` on an EAS cloud build only.

describe('EAS registry credential — mobile', () => {
  const AUTH_LINE = '//npm.pkg.github.com/:_authToken=${PACKAGES_READ_TOKEN}';
  const SCOPE_LINE = '@galanov-and-co:registry=https://npm.pkg.github.com';
  const TOKEN = 'test-token-not-a-secret';
  const CLOUD = { EAS_BUILD: 'true', EAS_BUILD_RUNNER: 'eas-build' };
  let targetDir: string;
  let appDir: string;

  beforeAll(async () => {
    targetDir = makeTargetDir();
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    appDir = path.join(targetDir, 'mobile', 'app');
  });
  afterAll(async () => {
    await rm(targetDir, { recursive: true, force: true });
  });

  /** Run the rendered script the way the hook does, with HOME pointed at a fresh directory. */
  async function runAuth(env: Record<string, string>, npmrc?: string) {
    const home = await mkdtemp(path.join(tmpdir(), 'cga-eas-home-'));
    tempDirs.push(home);
    if (npmrc !== undefined) await writeFile(path.join(home, '.npmrc'), npmrc, { mode: 0o644 });
    const result = spawnSync(process.execPath, ['tools/eas-registry-auth.mjs'], {
      cwd: appDir,
      env: { PATH: process.env['PATH'] ?? '', HOME: home, ...env },
      encoding: 'utf-8',
    });
    const file = path.join(home, '.npmrc');
    const written = (await fileExists(file)) ? await readText(file) : undefined;
    const mode = written === undefined ? undefined : (await stat(file)).mode & 0o777;
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      written,
      mode,
      home,
    };
  }

  it('the pre-install hook runs the script before its install', async () => {
    const pkg = await readJson(path.join(appDir, 'package.json'));
    const hook = (pkg['scripts'] as Record<string, string>)['eas-build-pre-install'] ?? '';
    expect(hook.split(' && ')[0]).toBe('node tools/eas-registry-auth.mjs');
    expect(hook.indexOf('eas-registry-auth')).toBeLessThan(hook.indexOf('pnpm install'));
    expect(await fileExists(path.join(appDir, 'tools', 'eas-registry-auth.mjs'))).toBe(true);
  });

  // EAS runs the hook with `pnpm run`; pnpm 11's verifyDepsBeforeRun defaults to
  // `install`, which would install before the hook body writes anything.
  it('turns off pnpm verify-deps install in every EAS build profile', async () => {
    const eas = await readJson(path.join(appDir, 'eas.json'));
    const profiles = eas['build'] as Record<string, { env?: Record<string, string> }>;
    expect(Object.keys(profiles).sort()).toEqual(['development', 'preview', 'production']);
    for (const [name, profile] of Object.entries(profiles)) {
      expect(profile.env?.['pnpm_config_verify_deps_before_run'], name).toBe('false');
    }
  });

  // Every cell where the script must not write: not EAS, a local EAS build, EAS_BUILD alone.
  it.each([
    ['no EAS variables', { PACKAGES_READ_TOKEN: TOKEN }],
    [
      'a local EAS build',
      { EAS_BUILD: 'true', EAS_BUILD_RUNNER: 'local-build-plugin', PACKAGES_READ_TOKEN: TOKEN },
    ],
    ['EAS_BUILD without the cloud runner', { EAS_BUILD: 'true', PACKAGES_READ_TOKEN: TOKEN }],
    [
      'the cloud runner without EAS_BUILD',
      { EAS_BUILD_RUNNER: 'eas-build', PACKAGES_READ_TOKEN: TOKEN },
    ],
  ])('writes nothing outside an EAS cloud build: %s', async (_cell, env) => {
    const run = await runAuth(env);
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBeUndefined();
  });

  it('leaves an existing ~/.npmrc byte-identical outside an EAS cloud build', async () => {
    const mine = '//npm.pkg.github.com/:_authToken=developer-own\n';
    const run = await runAuth({ PACKAGES_READ_TOKEN: TOKEN }, mine);
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBe(mine);
    expect(run.mode).toBe(0o644);
  });

  it.each([
    ['unset', {}],
    ['empty', { PACKAGES_READ_TOKEN: '' }],
    ['whitespace', { PACKAGES_READ_TOKEN: '  ' }],
  ])(
    'fails on an EAS cloud build with the secret %s, naming it, and writes nothing',
    async (_cell, env) => {
      const run = await runAuth({ ...CLOUD, ...env });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain('EAS environment secret PACKAGES_READ_TOKEN');
      expect(run.written).toBeUndefined();
    },
  );

  it('writes the scope and a credential reference, never the value, mode 0600', async () => {
    const run = await runAuth({ ...CLOUD, PACKAGES_READ_TOKEN: TOKEN });
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBe(`${SCOPE_LINE}\n${AUTH_LINE}\n`);
    expect(run.mode).toBe(0o600);
    expect(`${run.written}${run.stdout}${run.stderr}`).not.toContain(TOKEN);
    // NPM_CONFIG_USERCONFIG unset: the file is ~/.npmrc, and the message names it.
    expect(run.stdout).toContain(path.join(run.home, '.npmrc'));
  });

  // pnpm reads the file NPM_CONFIG_USERCONFIG names instead of ~/.npmrc when it is set
  // (devkit/how-to/read-github-packages-in-ci.md uses the same contract).
  it('writes to NPM_CONFIG_USERCONFIG when it is set, and leaves ~/.npmrc alone', async () => {
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'cga-eas-userconfig-'));
    tempDirs.push(elsewhere);
    const userconfig = path.join(elsewhere, 'npmrc');
    const run = await runAuth({
      ...CLOUD,
      PACKAGES_READ_TOKEN: TOKEN,
      NPM_CONFIG_USERCONFIG: userconfig,
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBeUndefined();
    expect(await readText(userconfig)).toBe(`${SCOPE_LINE}\n${AUTH_LINE}\n`);
    expect((await stat(userconfig)).mode & 0o777).toBe(0o600);
    expect(run.stdout).toContain(userconfig);
  });

  it('writes to ~/.npmrc when NPM_CONFIG_USERCONFIG is empty', async () => {
    const run = await runAuth({ ...CLOUD, PACKAGES_READ_TOKEN: TOKEN, NPM_CONFIG_USERCONFIG: '' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBe(`${SCOPE_LINE}\n${AUTH_LINE}\n`);
    expect(run.mode).toBe(0o600);
    expect(run.stdout).toContain(path.join(run.home, '.npmrc'));
  });

  it('keeps the builder’s other ~/.npmrc lines and replaces a stale registry entry', async () => {
    const run = await runAuth(
      { ...CLOUD, PACKAGES_READ_TOKEN: TOKEN },
      'registry=http://npm.cache.internal\n@galanov-and-co:registry=https://stale.example\n' +
        '//npm.pkg.github.com/:_authToken=stale\n',
    );
    expect(run.status, run.stderr).toBe(0);
    expect(run.written).toBe(`registry=http://npm.cache.internal\n${SCOPE_LINE}\n${AUTH_LINE}\n`);
    expect(run.mode).toBe(0o600);
  });
});

describe('addComponent — mobile parity with create', () => {
  it('produces the same on-disk shape via `add` as via `create`', async () => {
    // Root-only project, then `add mobile app`.
    const addDir = makeTargetDir();
    tempDirs.push(addDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: addDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });
    await addComponent('mobile', 'app', { projectRoot: addDir, skipInstall: true });

    // Reference project built via `create` in one shot.
    const createDir = makeTargetDir();
    tempDirs.push(createDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: createDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });

    // Manifest parity.
    const addSpec = await readJson(path.join(addDir, '.gco.spec.json'));
    const createSpec = await readJson(path.join(createDir, '.gco.spec.json'));
    expect(addSpec['components']).toEqual(createSpec['components']);

    // Workspace membership parity.
    const addWs = parseYaml(await readText(path.join(addDir, 'pnpm-workspace.yaml'))) as {
      packages: string[];
    };
    expect(addWs.packages).toContain('mobile/app');

    // release-please parity.
    const addRp = await readJson(path.join(addDir, '.github', 'release-please-config.json'));
    const createRp = await readJson(path.join(createDir, '.github', 'release-please-config.json'));
    expect((addRp['packages'] as Record<string, unknown>)['mobile/app']).toEqual(
      (createRp['packages'] as Record<string, unknown>)['mobile/app'],
    );

    // Rendered app.config.ts is byte-identical between flows.
    const addAppConfig = await readText(path.join(addDir, 'mobile', 'app', 'app.config.ts'));
    const createAppConfig = await readText(path.join(createDir, 'mobile', 'app', 'app.config.ts'));
    expect(addAppConfig).toBe(createAppConfig);

    // No compose service in either flow.
    const addCompose = parseYaml(await readText(path.join(addDir, 'compose.yaml'))) as {
      services?: Record<string, unknown>;
    };
    expect(Object.keys(addCompose.services ?? {}).filter((k) => k.startsWith('mobile-'))).toEqual(
      [],
    );
  });

  it('gives sibling mobile apps distinct bundle IDs', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir,
      components: { mobile: ['rider', 'driver'] },
      databases: {},
      install: false,
      git: false,
    });
    const rider = await readText(path.join(targetDir, 'mobile', 'rider', 'app.config.ts'));
    const driver = await readText(path.join(targetDir, 'mobile', 'driver', 'app.config.ts'));
    expect(rider).toContain("bundleIdentifier: 'co.galanov.myproduct.rider'");
    expect(driver).toContain("bundleIdentifier: 'co.galanov.myproduct.driver'");
  });

  it('prefixes a leading-digit identity segment so every segment starts with a letter', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: '3d-maps',
      org: 'galanov-and-co',
      domain: '3d-maps.dev',
      targetDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    const appConfig = await readText(path.join(targetDir, 'mobile', 'app', 'app.config.ts'));
    // '3dmaps' → leading digit → 'a3dmaps'; segments must start with a letter.
    expect(appConfig).toContain("bundleIdentifier: 'co.galanov.a3dmaps.app'");
    expect(appConfig).toContain("package: 'co.galanov.a3dmaps.app'");
    expect(appConfig).toContain("scheme: 'a3dmapsapp'");
  });

  it('add flow: re-renders the openapi config mobile edge + renders the mobile CI workflow', async () => {
    // Root-only, then `add worker api` (emits the openapi package + config.yaml),
    // then `add mobile app`. The mobile add re-renders config.yaml ONLY because a
    // worker surface is now present (the `add.ts` re-render trigger) — this guards
    // that path plus the add-path workflow parity the create-only tests miss.
    const dir = makeTargetDir();
    tempDirs.push(dir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });
    await addComponent('worker', 'api', { projectRoot: dir, skipInstall: true });
    await addComponent('mobile', 'app', { projectRoot: dir, skipInstall: true });

    // config.yaml re-rendered with the mobile edge (react-query client + calls).
    const cfg = parseYaml(await readText(path.join(dir, 'packages', 'openapi', 'config.yaml'))) as {
      components: { name: string; path: string; clientMode?: string; calls?: string[] }[];
    };
    const mobile = cfg.components.find((c) => c.name === 'mobile-app');
    expect(mobile).toBeDefined();
    expect(mobile?.path).toBe('mobile/app');
    expect(mobile?.clientMode).toBe('react-query');
    expect(mobile?.calls).toEqual(['worker-api']);

    // Add-path workflow parity: the per-instance mobile CI workflow rendered.
    expect(await fileExists(path.join(dir, '.github', 'workflows', 'mobile-app-ci.yml'))).toBe(
      true,
    );
  });
});

// ─── lefthook mobile hooks ───────────────────────────────────────────────────

interface LefthookSection {
  commands: Record<string, { root?: string; glob?: string; run?: string; stage_fixed?: boolean }>;
}
interface LefthookDoc {
  'pre-commit'?: LefthookSection;
  'pre-push'?: LefthookSection;
}

const MOBILE_HOOK_ORDER = ['app-format', 'app-lint-code', 'app-lint-tsc', 'app-test-unit'];

async function readLefthook(projectRoot: string): Promise<LefthookDoc> {
  return parseYaml(await readText(path.join(projectRoot, 'lefthook.yml'))) as LefthookDoc;
}

describe('lefthook — mobile pre-commit hooks', () => {
  it('emits format/lint-code/lint-tsc/test-unit, component-glob-scoped, and NO pre-push', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    const doc = await readLefthook(targetDir);
    const commands = doc['pre-commit']?.commands ?? {};
    for (const hook of MOBILE_HOOK_ORDER) {
      expect(commands[hook], `missing hook: ${hook}`).toBeDefined();
      // Single `*`, not `**` (gco-devkit#485). lefthook compiles globs with
      // gobwas and no separator argument, so `*` already matches any depth
      // INCLUDING zero, while the literal `/` after `**` forces at least one
      // directory — which silently skipped `mobile/app/app.config.ts` and every
      // other facet-root source file.
      expect(commands[hook]?.glob).toBe('mobile/app/*.{ts,tsx}');
      expect(commands[hook]?.root).toBe('mobile/app');
    }
    expect(commands['app-format']?.stage_fixed).toBe(true);
    expect(commands['app-lint-code']?.stage_fixed).toBe(true);
    expect(commands['app-lint-tsc']?.run).toBe('pnpm lint:tsc');
    expect(commands['app-test-unit']?.run).toBe('pnpm test:unit:related {staged_files}');
    // No mobile pre-push hooks (native builds / Maestro are too heavy).
    const prePush = doc['pre-push']?.commands ?? {};
    expect(Object.keys(prePush).filter((k) => k.startsWith('app-'))).toEqual([]);
  });

  it('produces byte-identical mobile hooks via `add` and via `create`', async () => {
    const addDir = makeTargetDir();
    tempDirs.push(addDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: addDir,
      components: {},
      databases: {},
      install: false,
      git: false,
    });
    await addComponent('mobile', 'app', { projectRoot: addDir, skipInstall: true });

    const createDir = makeTargetDir();
    tempDirs.push(createDir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: createDir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });

    const addCommands = (await readLefthook(addDir))['pre-commit']?.commands ?? {};
    const createCommands = (await readLefthook(createDir))['pre-commit']?.commands ?? {};
    for (const hook of MOBILE_HOOK_ORDER) {
      expect(addCommands[hook]).toEqual(createCommands[hook]);
    }
  });
});

// ─── CI/CD workflow rendering ────────────────────────────────────────────────

interface WorkflowDoc {
  on?: Record<string, unknown>;
  jobs?: Record<
    string,
    {
      uses?: string;
      if?: string;
      with?: Record<string, unknown>;
      secrets?: Record<string, unknown> | 'inherit';
    }
  >;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
}

async function readWorkflow(projectRoot: string, name: string): Promise<WorkflowDoc> {
  return parseYaml(
    await readText(path.join(projectRoot, '.github', 'workflows', name)),
  ) as WorkflowDoc;
}

describe('mobile workflows — rendering', () => {
  // One shared read-only scaffold (worker alongside so `packages/**`
  // path-filtering is exercised) — every assertion below only reads it.
  let dir: string;

  beforeAll(async () => {
    dir = makeTargetDir();
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: { mobile: ['rider', 'driver'], worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('renders one CI + one E2E workflow per mobile instance, and ONE deploy per type', async () => {
    const wf = (n: string) => fileExists(path.join(dir, '.github', 'workflows', n));
    expect(await wf('mobile-rider-ci.yml')).toBe(true);
    expect(await wf('mobile-driver-ci.yml')).toBe(true);
    expect(await wf('mobile-rider-e2e-android.yml')).toBe(true);
    expect(await wf('mobile-driver-e2e-android.yml')).toBe(true);
    // deploy is per-TYPE — exactly one file for all mobile apps.
    expect(await wf('mobile-deploy.yml')).toBe(true);
  });

  it('CI thin caller targets the reusable workflow with the right service path', async () => {
    const ci = await readWorkflow(dir, 'mobile-rider-ci.yml');
    expect(ci.jobs?.['ci']?.uses).toBe(
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-ci.yml@v1',
    );
    expect(ci.jobs?.['ci']?.with?.['service-path']).toBe('mobile/rider');
    expect(ci.concurrency?.['cancel-in-progress']).toBe(true);
  });

  it('deploy is manual-only and store-first (OTA is an explicit opt-in input)', async () => {
    const deploy = await readWorkflow(dir, 'mobile-deploy.yml');
    // Manual trigger ONLY — no push / schedule.
    expect(Object.keys(deploy.on ?? {})).toEqual(['workflow_dispatch']);
    const inputs =
      (
        deploy.on?.['workflow_dispatch'] as {
          inputs?: Record<string, { type?: string; default?: unknown; options?: string[] }>;
        }
      )?.inputs ?? {};
    // Store-first: OTA defaults OFF.
    expect(inputs['publish-ota']?.type).toBe('boolean');
    expect(inputs['publish-ota']?.default).toBe(false);
    expect(inputs['environment']?.options).toEqual(['staging', 'production']);
    // Never cancel an in-flight deploy (cicd.md §12).
    expect(deploy.concurrency?.['cancel-in-progress']).toBe(false);
    // Thin caller delegates to the shared reusable — the OTA-gated store-release
    // / ota-update jobs now live inside gco-mobile-deploy.yml. The caller maps
    // the dispatch input through and inherits the shared secrets
    // (portfolio/rules/secrets.md §4).
    expect(deploy.jobs?.['deploy']?.uses).toBe(
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-deploy.yml@v1',
    );
    expect(deploy.jobs?.['deploy']?.with?.['publish-ota']).toBe('${{ inputs.publish-ota }}');
    expect(deploy.jobs?.['deploy']?.secrets).toBe('inherit');
    // SENTRY_ORG / SENTRY_PROJECT are PUBLIC CONFIG — they travel as inputs
    // read from `vars.*`, never as secrets (portfolio/rules/secrets.md §2).
    // `vars.*` resolves an ORGANIZATION variable as readily as a repository
    // one, which is why only the header's instruction was ever wrong (#259)
    // and this expression is correct for both planes.
    expect(deploy.jobs?.['deploy']?.with?.['sentry-org']).toBe('${{ vars.SENTRY_ORG }}');
    expect(deploy.jobs?.['deploy']?.with?.['sentry-project']).toBe('${{ vars.SENTRY_PROJECT }}');
  });

  it('deploy header never directs a repository SENTRY_ORG (gco-devkit#259)', async () => {
    // A repo-level value SHADOWS the organization one of the same name, and the
    // shadowed value keeps working — rotate-once-propagate breaks with nothing
    // reporting it (portfolio/rules/secrets.md §3). The header used to tell the
    // operator to create exactly that variable. Nothing in the `with:` block
    // could catch it: `${{ vars.SENTRY_ORG }}` is correct either way. So this
    // guards the INSTRUCTION, which is the only artifact the defect lived in.
    const raw = await readText(path.join(dir, '.github', 'workflows', 'mobile-deploy.yml'));
    const header = raw.split('\n').filter((l) => l.startsWith('#'));
    /**
     * The header's bullet for one variable — its line plus its continuations,
     * unwrapped into one string. The prose wraps mid-sentence, so matching the
     * raw lines would make every assertion below hostage to where the wrap
     * falls.
     */
    const blockFor = (variable: string): string => {
      // A bullet opens at exactly three spaces of indent; its continuation
      // lines are indented under the name, and the block ends at the next
      // bullet or the first blank comment line.
      const start = header.findIndex((l) => new RegExp(`^#\\s{3}${variable}\\s`).test(l));
      expect(start, `the header has no bullet for ${variable}`).toBeGreaterThan(-1);
      const rest = header.slice(start + 1);
      const end = rest.findIndex((l) => /^#\s{3}\S/.test(l) || /^#\s*$/.test(l));
      return [header[start]!, ...(end === -1 ? rest : rest.slice(0, end))]
        .map((l) => l.replace(/^#\s*/, ''))
        .join(' ')
        .replace(/\s+/g, ' ');
    };
    // "Settings → Secrets and variables" is how this header tells an operator
    // to set something ON THIS REPO. SENTRY_PROJECT is per-product and must
    // carry it — which also proves the marker below is not matching nothing.
    const projectBullet = blockFor('SENTRY_PROJECT');
    expect(projectBullet).toContain('PER-PRODUCT');
    expect(projectBullet).toContain('Settings → Secrets and variables');

    const orgBullet = blockFor('SENTRY_ORG');
    expect(orgBullet).toContain('SHARED');
    expect(
      orgBullet,
      'the mobile deploy header directs the operator to set SENTRY_ORG on ' +
        'this repository; a repo variable shadows the organization one and ' +
        'silently defeats rotate-once-propagate (secrets.md §3, #259)',
    ).not.toContain('Settings → Secrets and variables');
    expect(orgBullet).toContain('already an ORGANIZATION variable');
    expect(orgBullet).toContain('Do NOT create a repository variable');
  });

  it('E2E is manual and behind the heavy-CI gate, non-blocking', async () => {
    const e2e = await readWorkflow(dir, 'mobile-rider-e2e-android.yml');
    // No cron: in a private repository the gated reusable would skip every scheduled run (gco-portfolio#236).
    expect(Object.keys(e2e.on ?? {})).toEqual(['workflow_dispatch']);
    expect(e2e.jobs?.['e2e']?.if).toBe(HEAVY_CI_GATE);
    // Thin caller delegates the Android E2E job to the shared reusable.
    expect(e2e.jobs?.['e2e']?.uses).toBe(
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-e2e-android.yml@v1',
    );
  });

  it('every rendered mobile workflow is valid YAML', async () => {
    for (const name of [
      'mobile-rider-ci.yml',
      'mobile-driver-ci.yml',
      'mobile-rider-e2e-android.yml',
      'mobile-driver-e2e-android.yml',
      'mobile-deploy.yml',
    ]) {
      const doc = await readWorkflow(dir, name);
      expect(doc.jobs, `${name} has no jobs`).toBeDefined();
      expect(Object.keys(doc.jobs ?? {}).length).toBeGreaterThan(0);
    }
  });

  it('excludes mobile paths from the release artifact matrix and from the staging dispatch', async () => {
    // release.yml is rendered for worker/go/mobile projects; mobile must be
    // filtered out of the artifact matrix and of the paths the staging deploy is
    // dispatched with. The artifact exclusion lives IN the matrix
    // (`strategy.matrix.exclude`), NOT a job-level `if:` — the `matrix` context is
    // unavailable in a job-level `if:`, so the old `!startsWith(matrix.path, 'mobile/')`
    // predicate silently never fired. The dispatch filters by its `EXCLUDED` list.
    const raw = await readText(path.join(dir, '.github', 'workflows', 'release.yml'));
    expect(raw).not.toContain("!startsWith(matrix.path, 'mobile/')");

    const doc = parseYaml(raw) as {
      jobs?: Record<
        string,
        {
          strategy?: { matrix?: { exclude?: { path?: string }[] } };
          steps?: { env?: Record<string, string> }[];
        }
      >;
    };
    const excluded = (doc.jobs?.['upload-release-artifacts']?.strategy?.matrix?.exclude ?? []).map(
      (e) => e.path,
    );
    expect(excluded, 'upload-release-artifacts must exclude both mobile paths').toEqual(
      expect.arrayContaining(['mobile/rider', 'mobile/driver']),
    );
    const dispatch = (doc.jobs?.['deploy-staging']?.steps ?? []).find(
      (step) => step.env?.['EXCLUDED'],
    );
    expect(
      JSON.parse(dispatch?.env?.['EXCLUDED'] ?? '[]'),
      'the staging dispatch must exclude both mobile paths',
    ).toEqual(expect.arrayContaining(['mobile/rider', 'mobile/driver']));
  });
});

// ─── OpenAPI client (react-query over the calls graph) ───────────────────────

describe('mobile OpenAPI client — calls edge + react-query', () => {
  // Mobile + worker: the worker owns `edge.yaml`, and mobile consumes it via a
  // `calls` edge generated in orval's react-query client mode.
  // Shared read-only scaffold — own afterAll (not tempDirs, which afterEach
  // would delete between the block's assertions).
  let dir: string;

  beforeAll(async () => {
    dir = makeTargetDir();
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: { mobile: ['app'], worker: ['api'] },
      databases: {},
      install: false,
      git: false,
    });
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('renders the mobile component into packages/openapi/config.yaml with clientMode: react-query + calls', async () => {
    const cfg = parseYaml(await readText(path.join(dir, 'packages', 'openapi', 'config.yaml'))) as {
      components: { name: string; path: string; clientMode?: string; calls?: string[] }[];
    };
    const mobile = cfg.components.find((c) => c.name === 'mobile-app');
    expect(mobile).toBeDefined();
    expect(mobile?.path).toBe('mobile/app');
    expect(mobile?.clientMode).toBe('react-query');
    expect(mobile?.calls).toEqual(['worker-api']);
  });

  it('wires the react-query consumer deps into the mobile package.json', async () => {
    const pkg = await readJson(path.join(dir, 'mobile', 'app', 'package.json'));
    const deps = pkg['dependencies'] as Record<string, string>;
    const devDeps = pkg['devDependencies'] as Record<string, string>;
    // Runtime: the generated client.ts imports the toolkit client; the hooks
    // import @tanstack/react-query — both bundle into the app.
    expect(deps['@tanstack/react-query']).toBe('catalog:');
    expect(deps['@galanov-and-co/openapi-toolkit']).toBe('catalog:');
    // Build-time codegen tool.
    expect(devDeps['orval']).toBe('catalog:');
  });

  it('commits the generated client (src/generated NOT git-ignored — the central drift gate diffs it)', async () => {
    const ignore = await readText(path.join(dir, 'mobile', 'app', '.gitignore'));
    const activeIgnores = ignore
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'));
    expect(activeIgnores).not.toContain('src/generated/');
  });
});

describe('mobile API clients — one origin, each client under its own prefix', () => {
  it('configures the Go service and Worker clients of a default scaffold from the origin at startup', async () => {
    const dir = makeTargetDir();
    tempDirs.push(dir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: { go: ['server'], worker: ['api'], mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    const app = path.join(dir, 'mobile', 'app');

    const wiring = await readText(path.join(app, 'src', 'utils', 'api-clients.ts'));
    expect(wiring).toContain(
      "import * as goServerClient from '@/generated/clients/go-server/client';",
    );
    expect(wiring).toContain(
      "import * as workerApiClient from '@/generated/clients/worker-api/client';",
    );
    expect(wiring).toContain('= [goServerClient, workerApiClient];');

    const layout = await readText(path.join(app, 'src', 'app', '_layout.tsx'));
    expect(layout).toContain('configureApiClients(apiOrigin);');
    expect(await readText(path.join(app, 'src', 'utils', 'env.ts'))).toContain(
      "process.env.EXPO_PUBLIC_API_ORIGIN ?? 'http://localhost:3000'",
    );

    // The scaffold's own unit test holds the request URLs each client must reach.
    const test = await readText(path.join(app, 'tests', 'api-clients.unit.test.ts'));
    expect(test).toContain('toBe(`${ORIGIN}/server/health`)');
    expect(test).toContain('toBe(`${ORIGIN}/edge/api/health`)');
  });

  it("re-renders an existing mobile app's clients when the project gains its first Go service, and not for a later one", async () => {
    const dir = makeTargetDir();
    tempDirs.push(dir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    const wiringPath = path.join(dir, 'mobile', 'app', 'src', 'utils', 'api-clients.ts');
    expect(await readText(wiringPath)).toContain('= [];');

    const first = await addComponent('go', 'server', { projectRoot: dir, skipInstall: true });
    expect(first.rewiredFiles).toEqual([
      'mobile/app/src/utils/api-clients.ts',
      'mobile/app/tests/api-clients.unit.test.ts',
    ]);
    expect(await readText(wiringPath)).toContain('= [goServerClient];');

    const later = await addComponent('go', 'billing', { projectRoot: dir, skipInstall: true });
    expect(later.rewiredFiles).toEqual([]);
  });

  it('names both files when it overwrites edits to them, and the wiring file says it is re-rendered', async () => {
    const dir = makeTargetDir();
    tempDirs.push(dir);
    await createProject({
      projectName: 'my-product',
      org: 'galanov-and-co',
      domain: 'my-product.dev',
      targetDir: dir,
      components: { mobile: ['app'] },
      databases: {},
      install: false,
      git: false,
    });
    const files = [
      'mobile/app/src/utils/api-clients.ts',
      'mobile/app/tests/api-clients.unit.test.ts',
    ];
    for (const file of files) {
      const full = path.join(dir, file);
      await writeFile(full, `${await readText(full)}// USER EDIT\n`);
    }

    const result = await addComponent('go', 'server', { projectRoot: dir, skipInstall: true });

    expect(result.rewiredFiles).toEqual(files);
    for (const file of files) {
      expect(await readText(path.join(dir, file))).not.toContain('USER EDIT');
    }
    const [banner] = (await readText(path.join(dir, files[0]!))).split('\n');
    expect(banner).toBe(
      "// Re-rendered by `create-gco-app add`: edits here are overwritten. Configure a client further in the app's own modules.",
    );
  });
});
