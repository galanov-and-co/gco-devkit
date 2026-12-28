/**
 * structure — mobile (Expo/React Native) component.
 *
 * The generic all-scenario structure files already cover the mobile scaffold where a
 * mobile scenario flows through them:
 *  - `structure-compose-config` — asserts EXACT compose service keys; its
 *    `expectedServiceKeys` omits mobile, so an erroneous `mobile-<name>` service
 *    would fail set-equality (the compose-opt-out guard, docker-gated).
 *  - `structure-dangling-refs` — `mobile-only` is a documented build-less scenario.
 *  - `structure-ci-command-mapping` — resolves `gco-mobile-ci.yml` and asserts every
 *    mobile CI project-script (`format:check`/`lint:tsc`/`lint:code`/`test:unit`/
 *    `test:integration`) maps to a real mobile script.
 *
 * This file adds the mobile-SPECIFIC structural assertions that have no generic
 * home, on BOTH `create` and `add` entry points where the shape is add-path
 * sensitive (the two entry points must not drift apart):
 *  1. compose opt-out — NO `mobile-*` service (a non-docker cross-check of the
 *     docker-gated `structure-compose-config` guard).
 *  2. absence shape — a mobile-ONLY project ships NO `packages/openapi` package
 *     (mobile consumes APIs via the openapi `calls:` graph, generating its
 *     react-query client in-place; there is no shared openapi workspace).
 *  3. per-instance CI — one `mobile-<name>-ci.yml` per mobile component, plus the
 *     per-type `mobile-deploy.yml` (per-instance emission).
 *  4. release-please — each mobile component registered as release-type `node`.
 *  5. workspace membership — `mobile/<name>` joined to the pnpm workspace.
 *  6. app identity — the rendered `app.config.ts` carries the reverse-DNS bundle
 *     ID `co.galanov.<project>.<component>` (org-independent) on
 *     BOTH `ios.bundleIdentifier` and `android.package`, and two mobile
 *     instances get DISTINCT bundle IDs.
 *  7. lefthook glob sanity — the 4 per-instance mobile pre-commit hooks
 *     (`-format`/`-lint-code`/`-lint-tsc`/`-test-unit`) each declare a glob that
 *     matches ≥1 scaffold file (the no-op guard, per instance).
 *  9. i18n derivation — every language surface the mobile component owns is
 *     what `gco-i18n sync` wrote from the spec's `i18n` block: `locales.ts`
 *     lists the languages, `catalogs.ts` loads one built catalog per language
 *     (the pseudo-locales gated out of production), and `expo-locales.json`,
 *     which `app.config.ts` reads, declares the user-facing ones to the OS.
 *     Run at TWO language sets: the scaffolder's default (`maxTier: 1`) and a
 *     narrower `maxTier: 0` with one language omitted, so a surface that kept
 *     the default set reads as a mismatch rather than a pass.
 *
 * STRUCTURAL only (generated, never installed) — cheap and always-run,
 * independent of capability gating.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countGobwasMatches,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  listScaffoldFiles,
  readJsonFile,
  readYamlFile,
  releasePackagePaths,
  scaffoldHas,
  workspacePackageDirs,
  type GeneratedScaffold,
} from '../harness/index.js';

// The scaffolder generates every scenario with these fixed identity inputs
// (`harness/generate.ts` — PROJECT_NAME / ORG). Mirror them so the app-identity
// assertion computes the expected bundle ID exactly.
const PROJECT_NAME = 'acceptance-app';

/**
 * Reverse-DNS segment sanitizer — a VERBATIM port of the template's own logic
 * (`templates/components/mobile/app.config.ts.eta`): strip non-alphanumerics,
 * lowercase, and prefix `a` if the result starts with a digit. Kept in lockstep
 * so a template drift surfaces here as a mismatch, not a silent pass.
 */
function sanitizeSeg(s: string): string {
  const cleaned = s.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return /^[0-9]/.test(cleaned) ? `a${cleaned}` : cleaned;
}

/** The bundle ID the template computes for a `<project>` / `<component>` pair. */
function expectedBundleId(project: string, component: string): string {
  return `co.galanov.${sanitizeSeg(project)}.${sanitizeSeg(component)}`;
}

/** Parsed `compose.yaml` service keys (empty when absent/serviceless). */
async function composeServiceKeys(projectDir: string): Promise<string[]> {
  const doc = (await readYamlFile(projectDir, 'compose.yaml')) as {
    services?: Record<string, unknown>;
  } | null;
  if (!doc || typeof doc !== 'object' || !doc.services) return [];
  return Object.keys(doc.services);
}

/** Scaffold-relative `.github/workflows/*.yml` basenames. */
async function workflowFiles(projectDir: string): Promise<string[]> {
  const files = await listScaffoldFiles(projectDir);
  return files
    .filter((f) => f.startsWith('.github/workflows/') && f.endsWith('.yml'))
    .map((f) => path.posix.basename(f));
}

/**
 * The 4 mobile pre-commit hook command keys for an instance, in emission order
 * (`src/scaffold/project-files/lefthook.ts` — `buildMobileHooks`).
 */
function mobileHookNames(name: string): string[] {
  return [
    `${name}-format`,
    `${name}-lint-code`,
    `${name}-lint-tsc`,
    `${name}-test-unit`,
  ];
}

/** Every glob-bearing lefthook pre-commit command, as `{ command, glob }`. */
function collectPreCommitGlobHooks(
  lefthook: unknown,
): { command: string; glob: string }[] {
  const out: { command: string; glob: string }[] = [];
  const pre = (lefthook as Record<string, unknown> | null)?.['pre-commit'];
  const commands = (pre as { commands?: Record<string, unknown> } | undefined)
    ?.commands;
  if (!commands) return out;
  for (const [command, raw] of Object.entries(commands)) {
    const glob = (raw as { glob?: unknown }).glob;
    if (typeof glob === 'string' && glob.length > 0) out.push({ command, glob });
  }
  return out;
}

/**
 * Shared per-scaffold mobile assertions (a mobile component named `name`).
 * Reused for both entry points and both instances of `full-multi-stack`.
 */
async function assertMobileInstance(
  scaffold: GeneratedScaffold,
  name: string,
): Promise<void> {
  const { projectDir } = scaffold;

  // (3) per-instance CI workflow + per-type deploy workflow.
  const workflows = await workflowFiles(projectDir);
  expect(
    workflows,
    `${scaffold.mode}: expected per-instance CI workflow mobile-${name}-ci.yml`,
  ).toContain(`mobile-${name}-ci.yml`);
  expect(
    workflows,
    `${scaffold.mode}: expected per-type mobile-deploy.yml`,
  ).toContain('mobile-deploy.yml');

  // (4) release-please registers the mobile component as release-type `node`.
  const releaseConfig = (await readJsonFile(
    projectDir,
    '.github/release-please-config.json',
  )) as {
    packages?: Record<string, { 'release-type'?: string; component?: string; 'exclude-paths'?: string[] }>;
  };
  const entry = releaseConfig.packages?.[`mobile/${name}`];
  expect(
    entry,
    `${scaffold.mode}: no release-please entry for mobile/${name}`,
  ).toBeDefined();
  expect(
    entry?.['release-type'],
    `${scaffold.mode}: mobile/${name} must be release-type "node"`,
  ).toBe('node');
  const testFolders = [`mobile/${name}/tests`, `mobile/${name}/.maestro`];
  expect(entry?.['exclude-paths']).toEqual(testFolders);
  for (const folder of testFolders) {
    expect(await scaffoldHas(projectDir, folder), `${scaffold.mode}: no ${folder}`).toBe(true);
  }
  const releasePaths = await releasePackagePaths(projectDir);
  expect(releasePaths).toContain(`mobile/${name}`);

  // (5) workspace membership — `mobile/<name>` joined the pnpm workspace.
  const wsDirs = await workspacePackageDirs(projectDir);
  expect(
    [...wsDirs.values()],
    `${scaffold.mode}: mobile/${name} not a pnpm workspace member`,
  ).toContain(`mobile/${name}`);

  // (6) app identity — rendered app.config.ts carries the reverse-DNS bundle ID
  // on ios.bundleIdentifier AND android.package (org-independent).
  const appConfig = await readFile(
    path.join(projectDir, 'mobile', name, 'app.config.ts'),
    'utf-8',
  );
  const bundleId = expectedBundleId(PROJECT_NAME, name);
  expect(
    appConfig,
    `${scaffold.mode}: mobile/${name} app.config.ts missing ios ` +
      `bundleIdentifier '${bundleId}'`,
  ).toContain(`bundleIdentifier: '${bundleId}'`);
  expect(
    appConfig,
    `${scaffold.mode}: mobile/${name} app.config.ts missing android ` +
      `package '${bundleId}'`,
  ).toContain(`package: '${bundleId}'`);

  // (7b) release.yml excludes this mobile path from the artifact matrix via
  // `strategy.matrix.exclude` — NOT a job-level `if:`, where the `matrix`
  // context is unavailable and `!startsWith(matrix.path, 'mobile/')` silently
  // never fires — and from the staging dispatch's `EXCLUDED` list, which
  // `deploy-staging` filters the released paths through (a native Expo app has
  // no build artifact; it ships via EAS/store from mobile-deploy.yml). A project
  // whose every release package is mobile emits neither job: nothing it
  // releases ships an archive or image.
  const releaseRaw = await readFile(
    path.join(projectDir, '.github', 'workflows', 'release.yml'),
    'utf-8',
  );
  expect(
    releaseRaw.includes("!startsWith(matrix.path, 'mobile/')"),
    `${scaffold.mode}: release.yml gates mobile in a job-level if — the matrix ` +
      `context is unavailable there, so the exclusion never fires`,
  ).toBe(false);
  const releaseDoc = (await readYamlFile(
    projectDir,
    '.github/workflows/release.yml',
  )) as {
    jobs?: Record<
      string,
      {
        strategy?: { matrix?: { exclude?: { path?: string }[] } };
        steps?: { env?: Record<string, string> }[];
      }
    >;
  };
  const shipsArtifacts = Object.values(releaseConfig.packages ?? {}).some(
    (p) => p.component?.startsWith('mobile-') !== true,
  );
  for (const job of ['upload-release-artifacts', 'deploy-staging']) {
    if (!shipsArtifacts) {
      expect(
        releaseDoc.jobs?.[job],
        `${scaffold.mode}: release.yml emits "${job}" for a project of mobile apps alone`,
      ).toBeUndefined();
      continue;
    }
    const dispatchExcluded = releaseDoc.jobs?.[job]?.steps?.find(
      (step) => step.env?.['EXCLUDED'] !== undefined,
    )?.env?.['EXCLUDED'];
    const excluded =
      job === 'deploy-staging'
        ? (JSON.parse(dispatchExcluded ?? '[]') as string[])
        : (releaseDoc.jobs?.[job]?.strategy?.matrix?.exclude ?? []).map(
            (e) => e.path,
          );
    expect(
      excluded,
      `${scaffold.mode}: release.yml job "${job}" must exclude mobile/${name}`,
    ).toContain(`mobile/${name}`);
  }

  // (7) lefthook glob sanity — the 4 mobile pre-commit hooks each match ≥1 file.
  const lefthook = await readYamlFile(projectDir, 'lefthook.yml');
  const globHooks = collectPreCommitGlobHooks(lefthook);
  const files = await listScaffoldFiles(projectDir);
  for (const command of mobileHookNames(name)) {
    const hook = globHooks.find((h) => h.command === command);
    expect(
      hook,
      `${scaffold.mode}: lefthook.yml missing mobile hook "${command}"`,
    ).toBeDefined();
    const matches = countGobwasMatches(hook!.glob, files);
    expect(
      matches,
      `${scaffold.mode}: mobile hook "${command}" glob "${hook!.glob}" ` +
        `matched ZERO scaffold files (a stale/wrong-depth glob)`,
    ).toBeGreaterThan(0);
  }
}

/** The languages a `maxTier` block ships, read off the registry the tool reads. */
function languagesFor(maxTier: number, omit: readonly string[] = []): string[] {
  return LANGUAGES.filter((language) => language.tier <= maxTier && !omit.includes(language.code)).map(
    (language) => language.code,
  );
}

/** The pseudo-locales every component ships outside production. */
const PSEUDO = ['en-XA', 'ar-XB'];

/** The string literals of a generated `export const NAME = [...] as const;`. */
function generatedList(source: string, name: string): string[] {
  const list = new RegExp(`export const ${name} = \\[([^\\]]*)\\] as const;`).exec(source);
  expect(list, `${name} is not in the generated file`).not.toBeNull();
  return [...list![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

/**
 * (9) i18n derivation — every language surface a mobile component owns is a
 * file `gco-i18n sync` wrote from `.gco.spec.json`'s `i18n` block, the single
 * source of truth (`portfolio/rules/i18n.md` §1). The caller states the
 * user-facing languages; the helper does not derive them, so a wrong derivation
 * cannot satisfy both sides at once.
 *
 * Three surfaces, three different silent failures:
 *
 *  - **The native declaration.** `ios/` and `android/` are CNG output and are
 *    never committed, so `app.config.ts` is the only place the OS ever learns
 *    which languages the app offers. It reads them from `expo-locales.json`; a
 *    config that kept a literal list looks correct in Expo Go and ships a
 *    binary the OS offers in other languages than the app's.
 *  - **The runtime list.** `LOCALES` is what the matcher resolves against; a
 *    language missing there is a language the app never shows.
 *  - **The catalog loader.** A language in `LOCALES` with no `loadCatalog`
 *    case renders nothing; a pseudo-locale loaded in production ships the
 *    pseudo catalog to users.
 */
async function assertMobileI18n(
  scaffold: GeneratedScaffold,
  name: string,
  expectedUserFacing: string[],
): Promise<void> {
  const { projectDir, mode } = scaffold;
  const appRel = (rel: string): string => path.posix.join('mobile', name, rel);
  const read = (rel: string): Promise<string> => readFile(path.join(projectDir, appRel(rel)), 'utf-8');

  const appConfig = await read('app.config.ts');
  expect(appConfig, `${mode}: app.config.ts does not read expo-locales.json`).toContain(
    "import expoLocales from './expo-locales.json';",
  );
  // Read the plugin's OWN block, not the whole file: a `supportedLocales` that
  // matched somewhere else in the config would satisfy a file-wide check while
  // the plugin stayed unconfigured.
  const block = /['"]expo-localization['"]\s*,\s*\{([\s\S]*?)\}/.exec(appConfig);
  expect(block, `${mode}: mobile/${name} app.config.ts has no expo-localization plugin block`).not.toBeNull();
  expect(block![1]).toMatch(/supportedLocales:\s*expoLocales\.supportedLocales/);
  // With either flag the plugin forces the layout to the DEVICE language on
  // every launch, over the language the user picked in the app.
  expect(block![1], `${mode}: the plugin must not set the layout direction`).not.toMatch(
    /supportsRTL|forcesRTL/,
  );
  expect(appConfig).toMatch(/^\s*locales: expoLocales\.locales,$/m);

  const expoLocales = (await readJsonFile(projectDir, appRel('expo-locales.json'))) as {
    supportedLocales: string[];
    locales: Record<string, unknown>;
  };
  expect(
    [...expoLocales.supportedLocales].sort(),
    `${mode}: the OS is offered exactly the user-facing languages, no pseudo-locale`,
  ).toEqual([...expectedUserFacing].sort());

  const locales = await read('src/utils/i18n/locales.ts');
  expect(generatedList(locales, 'USER_FACING_LOCALES').sort()).toEqual([...expectedUserFacing].sort());
  const all = generatedList(locales, 'LOCALES');
  expect(all.sort()).toEqual([...expectedUserFacing, ...PSEUDO].sort());

  // One loader case per language, a pseudo-locale only outside production.
  const catalogs = await read('src/utils/i18n/catalogs.ts');
  const cases = [...catalogs.matchAll(/case '([^']+)':\n\s*return (.*);/g)];
  expect(cases.map((m) => m[1]!).sort(), `${mode}: loadCatalog cases`).toEqual([...all].sort());
  for (const [, tag, body] of cases) {
    expect(body, `${mode}: the ${tag} case loads its own catalog`).toContain(`require('./catalogs/${tag}.json')`);
    expect(
      body!.startsWith("process.env.EXPO_PUBLIC_APP_ENV === 'production' ? undefined"),
      `${mode}: ${tag} is ${PSEUDO.includes(tag!) ? '' : 'not '}a pseudo-locale`,
    ).toBe(PSEUDO.includes(tag!));
  }

  // The pre-sync per-component catalogs are gone, and the built ones exist.
  const files = await listScaffoldFiles(projectDir);
  expect(files.filter((f) => f.startsWith(appRel('messages/')))).toEqual([]);
  const built = files
    .filter((f) => f.startsWith(appRel('src/utils/i18n/catalogs/')) && f.endsWith('.json'))
    .map((f) => path.posix.basename(f, '.json'))
    .sort();
  expect(built, `${mode}: one built catalog per language`).toEqual([...all].sort());
}

/**
 * (8) gluestack-ui bake-in (mobile/styling.md §2–§4) — a mobile scaffold ships
 * gluestack as a first-class part: the runtime deps as catalog references (the JS
 * set on the default catalog, the native/SDK-coupled modules on the frozen
 * `catalog:expo`), a provider that DEFAULTS `mode` to "system" (OS light/dark,
 * not a forced theme — the shipped gluestack default is 'dark'), that provider
 * MOUNTED `mode="system"` in the root layout, and `src/global.css` carrying
 * gluestack's semantic token roles in BOTH color schemes.
 */
async function assertGluestackBakeIn(
  scaffold: GeneratedScaffold,
  name: string,
): Promise<void> {
  const { projectDir, mode } = scaffold;
  const appRel = (rel: string): string => path.join('mobile', name, rel);
  const appAbs = (rel: string): string => path.join(projectDir, 'mobile', name, rel);

  // (a) gluestack runtime deps present as catalog references.
  const pkg = (await readJsonFile(projectDir, appRel('package.json'))) as {
    dependencies?: Record<string, string>;
  };
  const deps = pkg.dependencies ?? {};
  expect(deps['@galanov-and-co/i18n'], `${mode}: i18n runtime dep`).toBe('catalog:');
  expect(deps['@gluestack-ui/core'], `${mode}: @gluestack-ui/core dep`).toBe('catalog:');
  expect(deps['@gluestack-ui/utils'], `${mode}: @gluestack-ui/utils dep`).toBe('catalog:');
  // Native/SDK-coupled modules ride the FROZEN Expo catalog. All three are blessed by
  // the pinned SDK's `bundledNativeModules.json`, so the split moved them out of
  // `catalog:mobile` and into `catalog:expo` — where the SDK, not Renovate, decides the
  // version. THE RETARGET HAD TO BE EXPLICIT: `catalog:mobile` still exists and still
  // holds real entries, so the old expectation went on resolving to a live catalog and
  // simply became wrong rather than unresolvable. Naming the catalog in each message
  // keeps a future move loud instead of a one-word diff.
  expect(
    deps['react-native-reanimated'],
    `${mode}: react-native-reanimated is SDK-blessed and must ride catalog:expo`,
  ).toBe('catalog:expo');
  expect(
    deps['react-native-worklets'],
    `${mode}: react-native-worklets is SDK-blessed and must ride catalog:expo`,
  ).toBe('catalog:expo');
  expect(
    deps['react-native-svg'],
    `${mode}: react-native-svg is SDK-blessed and must ride catalog:expo`,
  ).toBe('catalog:expo');
  expect(
    existsSync(appAbs('src/utils/format.ts')),
    `${mode}: mobile format boundary is missing`,
  ).toBe(true);

  // (b) the committed provider DEFAULTS mode to "system" (not just the mount) —
  // the shipped gluestack default is 'dark', which would force dark (§4).
  const provider = await readFile(
    appAbs('src/components/ui/gluestack-ui-provider/index.tsx'),
    'utf-8',
  );
  expect(
    provider,
    `${mode}: gluestack provider must DEFAULT mode to "system"`,
  ).toMatch(/mode\s*=\s*'system'/);

  // (c) the root layout MOUNTS <GluestackUIProvider mode="system">.
  const layout = await readFile(appAbs('src/app/_layout.tsx'), 'utf-8');
  expect(
    layout,
    `${mode}: _layout.tsx must mount <GluestackUIProvider mode="system">`,
  ).toMatch(/<GluestackUIProvider\s+mode="system">/);

  // (c2) the root layout MOUNTS the i18n provider, and the provider re-reads the
  // device language when the app returns to the foreground (Android changes the
  // language per app without a restart; tech-stack.md §1). Nothing else pins
  // these: the provider is unit-tested in isolation, so a layout that stopped
  // mounting it keeps the unit suite, tsc, eslint and the structure tier green.
  expect(layout, `${mode}: _layout.tsx must mount <I18nProvider>`).toMatch(/<I18nProvider>/);
  const i18nProvider = await readFile(appAbs('src/utils/i18n/provider.tsx'), 'utf-8');
  expect(
    i18nProvider,
    `${mode}: the provider must re-read the device language on foreground`,
  ).toMatch(/AppState\.addEventListener\('change'/);

  // (d) global.css defines gluestack's semantic roles in BOTH schemes.
  const css = await readFile(appAbs('src/global.css'), 'utf-8');
  const rolesFor = (scheme: 'light' | 'dark'): string[] => {
    const block = new RegExp(`@variant ${scheme}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
    return block ? [...block[1]!.matchAll(/--([\w-]+)\s*:/g)].map((m) => m[1]!) : [];
  };
  for (const scheme of ['light', 'dark'] as const) {
    const roles = rolesFor(scheme);
    for (const role of ['primary', 'muted-foreground', 'border', 'card']) {
      expect(
        roles,
        `${mode}: global.css @variant ${scheme} missing --${role}`,
      ).toContain(role);
    }
  }
}

describe('structure — mobile structural (mobile-only, create + add) [structure]', () => {
  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('mobile-only');
    created = await generateViaCreate(scenario, { generateLockfile: false });
    added = await generateViaAdd(scenario, { generateLockfile: false });
  }, 6 * 60_000);

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  for (const mode of ['create', 'add'] as const) {
    describe(`${mode}-built`, () => {
      const get = () => (mode === 'create' ? created : added);

      // (1) compose opt-out — no `mobile-*` service (non-docker cross-check).
      it('compose.yaml has NO mobile service (opt-out)', async () => {
        const keys = await composeServiceKeys(get().projectDir);
        const mobileServices = keys.filter((k) => k.startsWith('mobile-'));
        expect(
          mobileServices,
          `${mode}: compose.yaml unexpectedly declares mobile service(s)`,
        ).toEqual([]);
        // The stack still has its base proxy — proves we parsed a real file.
        expect(keys).toContain('traefik');
      });

      // (2) absence shape — a mobile-only project has NO openapi package.
      it('ships NO packages/openapi package (mobile-only absence shape)', async () => {
        const projectDir = get().projectDir;
        expect(
          await scaffoldHas(projectDir, 'packages/openapi'),
          `${mode}: mobile-only project must not emit packages/openapi`,
        ).toBe(false);
        const wsDirs = await workspacePackageDirs(projectDir);
        expect(
          [...wsDirs.keys()].filter((n) => n.includes('openapi')),
          `${mode}: mobile-only workspace must have no openapi package`,
        ).toEqual([]);
      });

      it('ships no e2e package and no e2e workflow: it serves nothing they can test', async () => {
        const projectDir = get().projectDir;
        expect(await scaffoldHas(projectDir, 'e2e')).toBe(false);
        expect(await scaffoldHas(projectDir, '.github/workflows/e2e-ci.yml')).toBe(false);
        expect([...(await workspacePackageDirs(projectDir)).values()]).toEqual(['mobile/app']);
      });

      it('mobile "app" — per-instance CI, release, workspace, identity, hooks', async () => {
        await assertMobileInstance(get(), 'app');
      });

      it('mobile "app" — gluestack baked in (deps, provider default, mount, tokens)', async () => {
        await assertGluestackBakeIn(get(), 'app');
      });

      it('mobile "app" — i18n surfaces derive from the spec', async () => {
        // The scenario seeds no `i18n`, so this is the SCAFFOLDER's own
        // declaration — `maxTier: 1` — with nothing omitted.
        await assertMobileI18n(get(), 'app', languagesFor(1));
      });
    });
  }
});

describe('structure — mobile i18n derivation from a narrower spec [structure]', () => {
  // The default scaffold ships every Tier 0 and Tier 1 language, and a surface
  // hardcoded to that set passes it. This spec ships fewer, minus one, so only a
  // derived surface passes. Both entry points, because `add` reads the block back
  // off the manifest rather than receiving it as an argument.
  const i18n = { defaultLocale: 'en', maxTier: 0, omit: ['de'] };
  const expected = languagesFor(0, ['de']);

  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('mobile-only');
    created = await generateViaCreate(scenario, { generateLockfile: false, i18n });
    added = await generateViaAdd(scenario, { generateLockfile: false, i18n });
  }, 6 * 60_000);

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  it('the narrower set is a real subset of the default', () => {
    // The scaffold below would prove nothing if the two sets were equal.
    expect(expected).toContain('ar');
    expect(expected).not.toContain('de');
    expect(expected).not.toContain('af');
    expect(expected.length).toBeLessThan(languagesFor(1).length);
  });

  for (const mode of ['create', 'add'] as const) {
    it(`${mode}: the spec's languages reach every derived surface`, async () => {
      await assertMobileI18n(mode === 'create' ? created : added, 'app', expected);
    });
  }
});

describe('structure — mobile per-instance structural (full-multi-stack) [structure]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    // Two mobile instances (`rider`, `driver`) — the only scenario that
    // exercises the per-instance / distinct-bundle-ID contract. Generate-only
    // (no install) so this stays a cheap structure check.
    scaffold = await generateViaCreate(getScenario('full-multi-stack'), {
      generateLockfile: false,
    });
  }, 6 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it('emits a CI workflow per mobile instance', async () => {
    const workflows = await workflowFiles(scaffold.projectDir);
    expect(workflows).toContain('mobile-rider-ci.yml');
    expect(workflows).toContain('mobile-driver-ci.yml');
  });

  // Distinctness rides here rather than in a test of its own: each call pins
  // the instance's OWN expected bundle ID against its OWN `app.config.ts`, and
  // `rider`/`driver` yield different ids, so a template that collapsed the
  // component segment fails the second call. A separate "the two ids differ"
  // test compared two outputs of this file's pure helper and never opened the
  // scaffold — it stayed green against exactly that mutation.
  it('each mobile instance passes the full structural contract', async () => {
    await assertMobileInstance(scaffold, 'rider');
    await assertMobileInstance(scaffold, 'driver');
  });

  it('each mobile instance gets its own derived i18n surfaces', async () => {
    // Per-instance because sync writes every surface per component: a sync that
    // wrote only the first instance would leave the second with no catalogs.
    await assertMobileI18n(scaffold, 'rider', languagesFor(1));
    await assertMobileI18n(scaffold, 'driver', languagesFor(1));
  });
});
