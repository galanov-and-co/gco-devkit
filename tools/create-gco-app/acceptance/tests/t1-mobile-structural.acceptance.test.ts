/**
 * T1 structural — mobile (Expo/React Native) component (execution plan §6.2,
 * §6.4, §6.7; design §9 T1 row).
 *
 * The generic all-scenario T1 files already cover the mobile scaffold where a
 * mobile scenario flows through them:
 *  - `t1-compose-config` — asserts EXACT compose service keys; its
 *    `expectedServiceKeys` omits mobile, so an erroneous `mobile-<name>` service
 *    would fail set-equality (the compose-opt-out guard, docker-gated).
 *  - `t1-dangling-refs` — `mobile-only` is a documented build-less scenario.
 *  - `t1-ci-command-mapping` — resolves `gco-mobile-ci.yml` and asserts every
 *    mobile CI project-script (`format:check`/`lint:tsc`/`lint:code`/`test:unit`/
 *    `test:integration`) maps to a real mobile script.
 *
 * This file adds the mobile-SPECIFIC structural assertions that have no generic
 * home, on BOTH `create` and `add` entry points where the shape is add-path
 * sensitive (D7):
 *  1. compose opt-out — NO `mobile-*` service (a non-docker cross-check of the
 *     docker-gated `t1-compose-config` guard; §5.17).
 *  2. absence shape — a mobile-ONLY project ships NO `packages/openapi` package
 *     (mobile consumes APIs via the openapi `calls:` graph, generating its
 *     react-query client in-place; there is no shared openapi workspace).
 *  3. per-instance CI — one `mobile-<name>-ci.yml` per mobile component, plus the
 *     per-type `mobile-deploy.yml` (§6.7 per-instance emission).
 *  4. release-please — each mobile component registered as release-type `node`.
 *  5. workspace membership — `mobile/<name>` joined to the pnpm workspace.
 *  6. app identity — the rendered `app.config.ts` carries the reverse-DNS bundle
 *     ID `co.galanov.<project>.<component>` (org-independent — design §5.9) on
 *     BOTH `ios.bundleIdentifier` and `android.package`, and two mobile
 *     instances get DISTINCT bundle IDs.
 *  7. lefthook glob sanity — the 4 per-instance mobile pre-commit hooks
 *     (`-format`/`-lint-code`/`-lint-tsc`/`-test-unit`) each declare a glob that
 *     matches ≥1 scaffold file (§6.5 no-op guard, per instance).
 *  9. i18n derivation — the `expo-localization` plugin block is present, its
 *     `supportedLocales` equals the manifest's USER-FACING locales, and there is
 *     one `messages/<tag>.json` catalog per user-facing locale AT THE COMPONENT
 *     ROOT. Mobile ships no pseudo-locale, so the two views coincide on every
 *     scenario here, none of which declares one.
 *     Run at TWO MARKET counts: every scenario in the matrix is single-market
 *     (the scaffolder's own default, `['en', 'en-XA']`, of which mobile ships
 *     `['en']`), and at one market locale a DERIVED mobile surface and a
 *     hardcoded `['en']` are the same bytes — so a second scaffold declares
 *     three market locales and is the only thing that can tell them apart.
 *
 * STRUCTURAL only (Phase 1 generate, no install) — cheap and always-run,
 * independent of capability gating.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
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
  )) as { packages?: Record<string, { 'release-type'?: string }> };
  const entry = releaseConfig.packages?.[`mobile/${name}`];
  expect(
    entry,
    `${scaffold.mode}: no release-please entry for mobile/${name}`,
  ).toBeDefined();
  expect(
    entry?.['release-type'],
    `${scaffold.mode}: mobile/${name} must be release-type "node"`,
  ).toBe('node');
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

  // (7b) release.yml excludes this mobile path from the artifact + staging
  // matrices via `strategy.matrix.exclude` — NOT a job-level `if:`, where the
  // `matrix` context is unavailable and `!startsWith(matrix.path, 'mobile/')`
  // silently never fires (a native Expo app has no build artifact; it ships via
  // EAS/store from mobile-deploy.yml).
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
      { strategy?: { matrix?: { exclude?: { path?: string }[] } } }
    >;
  };
  for (const job of ['upload-release-artifacts', 'deploy-staging']) {
    const excluded = (
      releaseDoc.jobs?.[job]?.strategy?.matrix?.exclude ?? []
    ).map((e) => e.path);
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

/**
 * (9) i18n derivation — every locale surface a mobile component owns is derived
 * from `.gco.spec.json`'s `i18n` block, the single source of truth
 * (`portfolio/rules/i18n.md` §1) — specifically from its USER-FACING view, since
 * mobile ships no pseudo-locale. One must reach neither `supportedLocales`, nor
 * `SUPPORTED_LOCALES`, nor the mobile `messages/` directory.
 *
 * **The two views are passed in SEPARATELY, not derived here.** No scenario in
 * this matrix declares a pseudo-locale, so `declared` and `userFacing` coincide
 * everywhere except the one scenario built for it — and a helper that computed
 * the narrowing itself would be running the same predicate the scaffolder ran,
 * so a wrong predicate would satisfy both sides at once. Each caller states what
 * mobile must ship.
 *
 * Two surfaces, two different silent failures:
 *
 *  - **The native declaration.** `ios/` and `android/` are CNG output and are
 *    never committed, so the `expo-localization` plugin block in
 *    `app.config.ts` is the only place the OS ever learns which languages the
 *    app offers. A locale in the JS bundle and absent here looks correct in Expo
 *    Go and ships an English-only binary.
 *  - **The catalog location.** `gco-doctor`'s i18n rule resolves
 *    `path.join(componentDir, 'messages')`. Catalogs under `src/` read as an
 *    UNWIRED surface, which the rule deliberately does not report while the
 *    declaration is one a project can carry unwired — `['en']`, or the scaffold's
 *    own `['en', 'en-XA']` — so the wrong location stays green until someone
 *    declares a MARKET locale.
 */
async function assertMobileI18n(
  scaffold: GeneratedScaffold,
  name: string,
  expectedLocales: string[],
  /** What mobile must actually ship. Defaults to the declaration, which is the
   *  same thing only on a project that declares no pseudo-locale — NOT on a
   *  default scaffold, which declares one. */
  expectedUserFacing: string[] = expectedLocales,
): Promise<void> {
  const { projectDir, mode } = scaffold;
  const appDir = path.join(projectDir, 'mobile', name);

  // The manifest is the source; everything below is compared against IT, not
  // against a literal, so the assertion cannot pass by both sides being wrong.
  const spec = (await readJsonFile(projectDir, '.gco.spec.json')) as {
    i18n?: { defaultLocale?: string; locales?: string[] };
  };
  const declared = spec.i18n?.locales ?? [];
  expect(declared, `${mode}: manifest locales`).toEqual(expectedLocales);

  const appConfig = await readFile(path.join(appDir, 'app.config.ts'), 'utf-8');
  // Read the plugin's OWN block, not the whole file: a `supportedLocales` that
  // matched somewhere else in the config would satisfy a file-wide substring
  // check while the plugin stayed unconfigured.
  const block = /['"]expo-localization['"]\s*,\s*\{([\s\S]*?)\}/.exec(appConfig);
  expect(
    block,
    `${mode}: mobile/${name} app.config.ts has no expo-localization plugin block — ` +
      `the OS-visible locale set has no declaration point (ios/ and android/ are CNG)`,
  ).not.toBeNull();
  const pluginBlock = block![1]!;

  const supported = [...pluginBlock.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  expect(
    supported,
    `${mode}: supportedLocales must equal the manifest's USER-FACING i18n.locales, in order — ` +
      `this list reaches CFBundleLocalizations and the store listing`,
  ).toEqual(expectedUserFacing);
  expect(pluginBlock, `${mode}: supportsRTL must be enabled`).toMatch(/supportsRTL:\s*true/);

  // Catalogs: one per locale, at the COMPONENT ROOT.
  const files = await listScaffoldFiles(projectDir);
  const catalogs = files
    .filter((f) => f.startsWith(`mobile/${name}/messages/`) && f.endsWith('.json'))
    .map((f) => path.posix.basename(f, '.json'))
    .sort();
  expect(
    catalogs,
    `${mode}: mobile/${name}/messages must hold exactly one catalog per user-facing locale`,
  ).toEqual([...expectedUserFacing].sort());

  // The fan-out template itself must never ship, and `src/i18n/` — the location
  // the doctor does NOT read — must not exist.
  expect(files).not.toContain(`mobile/${name}/messages/__locale__.json`);
  expect(
    files.filter((f) => f.startsWith(`mobile/${name}/src/i18n/`)),
    `${mode}: catalogs/runtime must not live at src/i18n — gco-doctor reads ` +
      `<componentDir>/messages, and while the declaration is one a project can ` +
      `carry unwired the mismatch is not reported`,
  ).toEqual([]);

  // Every non-default catalog starts as a copy of the default: that is the
  // translator's starting point AND the state the parity gate is defined on.
  const defaultLocale = spec.i18n?.defaultLocale ?? '';
  const defaultKeys = Object.keys(
    (await readJsonFile(projectDir, `mobile/${name}/messages/${defaultLocale}.json`)) as Record<
      string,
      unknown
    >,
  ).sort();
  expect(defaultKeys.length, `${mode}: default catalog is empty`).toBeGreaterThan(0);
  for (const tag of expectedUserFacing) {
    if (tag === defaultLocale) continue;
    const keys = Object.keys(
      (await readJsonFile(projectDir, `mobile/${name}/messages/${tag}.json`)) as Record<
        string,
        unknown
      >,
    ).sort();
    expect(keys, `${mode}: messages/${tag}.json key set`).toEqual(defaultKeys);
  }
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

  // (c2) the root layout CALLS useDeviceLocale() — the Android foreground
  // locale re-read (tech-stack.md §1). Nothing else pins this line: the hook is
  // unit-tested in isolation, so deleting the call keeps the unit suite, tsc,
  // eslint and T1 green, and Maestro asserts on a settled tree — while the most
  // expensive-to-find behaviour in the mobile i18n path silently stops working.
  // `<I18nextProvider>` is deliberately NOT pinned: `i18n.use(initReactI18next)`
  // already registers the instance as react-i18next's default, so that mount is
  // redundant and its removal is not a regression. The hook call is.
  expect(
    layout,
    `${mode}: _layout.tsx must call useDeviceLocale() — the Android foreground locale re-read`,
  ).toMatch(/^\s*useDeviceLocale\(\);\s*$/m);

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

describe('T1 — mobile structural (mobile-only, create + add) [T1]', () => {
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
      it('compose.yaml has NO mobile service (opt-out, §5.17)', async () => {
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

      it('mobile "app" — per-instance CI, release, workspace, identity, hooks', async () => {
        await assertMobileInstance(get(), 'app');
      });

      it('mobile "app" — gluestack baked in (deps, provider default, mount, tokens)', async () => {
        await assertGluestackBakeIn(get(), 'app');
      });

      it('mobile "app" — i18n surfaces derive from the manifest', async () => {
        // The scenario seeds no `i18n`, so this is the SCAFFOLDER's own
        // declaration — `['en', 'en-XA']` — of which mobile ships `['en']`.
        await assertMobileI18n(get(), 'app', ['en', 'en-XA'], ['en']);
      });
    });
  }
});

describe('T1 — mobile i18n derivation at MORE THAN ONE locale [T1]', () => {
  // Every scenario in the matrix is single-MARKET, so `supportedLocales: ['en']`
  // and the user-facing view of `['<the manifest>']` are indistinguishable
  // there — a hardcoded default passes both. This is the only scaffold that can
  // tell them apart, and it runs through BOTH entry points because the add path
  // reads the locale block back off the manifest rather than receiving it as an
  // argument.
  const LOCALES = ['en', 'de', 'pt-BR'];
  const i18n = { defaultLocale: 'en', locales: LOCALES };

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

  for (const mode of ['create', 'add'] as const) {
    it(`${mode}: three declared locales reach every derived surface`, async () => {
      await assertMobileI18n(mode === 'create' ? created : added, 'app', LOCALES);
    });
  }

  it('imports every emitted catalog into the generated runtime', async () => {
    // A catalog on disk that nothing imports is a market that ships as English.
    const instance = await readFile(
      path.join(created.projectDir, 'mobile', 'app', 'src', 'utils', 'i18n', 'instance.ts'),
      'utf-8',
    );
    for (const tag of LOCALES) {
      expect(instance, `instance.ts does not import messages/${tag}.json`).toContain(
        `../../../messages/${tag}.json`,
      );
    }
    const locales = await readFile(
      path.join(created.projectDir, 'mobile', 'app', 'src', 'utils', 'i18n', 'locales.ts'),
      'utf-8',
    );
    expect(locales).toContain("SUPPORTED_LOCALES = ['en', 'de', 'pt-BR']");
  });
});

describe('T1 — mobile excludes a DECLARED pseudo-locale entirely [T1]', () => {
  // The only scaffold in this file whose declaration and user-facing view
  // differ, and therefore the only one that can tell "mobile derives from the
  // manifest" from "mobile derives from the manifest's user-facing view". Both
  // entry points, because `add` re-reads the block off the manifest rather than
  // receiving it.
  //
  // The decisive reason mobile is excluded is BUNDLE SHAPE, not store exposure:
  // `instance.ts` imports every catalog statically with no per-locale
  // splitting, so a pseudo catalog would ride into every user's production
  // bundle. Store exposure is real too, and it is what `supportedLocales`
  // carries.
  const DECLARED = ['en', 'de', 'en-XA'];
  const USER_FACING = ['en', 'de'];
  const i18n = { defaultLocale: 'en', locales: DECLARED };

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

  for (const mode of ['create', 'add'] as const) {
    it(`${mode}: the pseudo-locale is declared but reaches no mobile surface`, async () => {
      await assertMobileI18n(
        mode === 'create' ? created : added,
        'app',
        DECLARED,
        USER_FACING,
      );
    });
  }

  it('narrows the SUPPORTED_LOCALES producer itself', async () => {
    // The producer, asserted directly. Everything else in this describe reads a
    // surface that DERIVES from it — `app.config.ts`, the catalogs, the
    // imports — and `SUPPORTED_LOCALES` additionally feeds seven usage sites
    // across five consumer files that no acceptance assertion reaches: the
    // device-locale resolver, the root layout's Intl capability assertion,
    // i18next's `lng`/`supportedLngs`, and the project's own unit expectations.
    //
    // Added after a mutation proved the gap: putting this producer back on the
    // full declared list left every other assertion in this file GREEN, because
    // none of them read this file.
    const locales = await readFile(
      path.join(created.projectDir, 'mobile', 'app', 'src', 'utils', 'i18n', 'locales.ts'),
      'utf-8',
    );

    expect(locales).toContain(`SUPPORTED_LOCALES = ['en', 'de'] as const;`);
    expect(locales, 'the pseudo-locale reached the mobile producer').not.toContain('en-XA');
  });

  it('imports exactly the emitted catalogs, and no pseudo catalog', async () => {
    // The paired failure this holds shut. A catalog on disk that nothing
    // imports is a market shipping as English; an IMPORT whose catalog was not
    // emitted is `TS2307` and the app stops compiling. Both directions are
    // asserted, because the fan-out and this file are held together by hand —
    // `gco-doctor` reads `app.config.ts` and `messages/`, never `instance.ts`.
    const appDir = path.join(created.projectDir, 'mobile', 'app');
    const instance = await readFile(
      path.join(appDir, 'src', 'utils', 'i18n', 'instance.ts'),
      'utf-8',
    );

    const imported = [...instance.matchAll(/\.\.\/\.\.\/\.\.\/messages\/([^']+)\.json/g)]
      .map((m) => m[1]!)
      .sort();
    expect(imported).toEqual([...USER_FACING].sort());

    const files = await listScaffoldFiles(created.projectDir);
    const onDisk = files
      .filter((f) => f.startsWith('mobile/app/messages/') && f.endsWith('.json'))
      .map((f) => path.posix.basename(f, '.json'))
      .sort();
    expect(onDisk, 'every emitted mobile catalog is imported, and vice versa').toEqual(imported);
  });

  it('the FRONTEND of the same project still ships the pseudo catalog', async () => {
    // The complement, and the reason it is asserted from the mobile file: the
    // exclusion is MOBILE's, not the project's. The frontend catalog is what
    // makes Paraglide compile the locale at all, so an implementation that
    // narrowed the fan-out project-wide would pass every assertion above and
    // silently produce an empty pseudo catalog three phases downstream.
    // `full-multi-stack`, NOT `full-stack`: the latter declares no mobile
    // component at all, so "mobile ships no pseudo catalog" would hold against
    // an empty set. The denominators below are what make that impossible to
    // reintroduce.
    const scenario = getScenario('full-multi-stack');
    const scaffold = await generateViaCreate(scenario, { generateLockfile: false, i18n });
    try {
      const files = await listScaffoldFiles(scaffold.projectDir);
      const catalogsUnder = (root: string): string[] =>
        files
          .filter((f) => new RegExp(`^${root}/[^/]+/messages/.+\\.json$`).test(f))
          .map((f) => path.posix.basename(f, '.json'));

      const frontendCatalogs = catalogsUnder('frontend');
      expect(frontendCatalogs.length, 'no frontend catalogs found at all').toBeGreaterThan(0);
      expect(frontendCatalogs).toContain('en-XA');

      const mobileCatalogs = catalogsUnder('mobile');
      expect(mobileCatalogs.length, 'no mobile catalogs found at all').toBeGreaterThan(0);
      expect(mobileCatalogs).not.toContain('en-XA');
      // …and the markets ARE there, so the absence above is a filter rather
      // than a fan-out that emitted nothing for mobile.
      expect(new Set(mobileCatalogs)).toEqual(new Set(['en', 'de']));
    } finally {
      await cleanupDir(scaffold.scenarioDir);
    }
  }, 6 * 60_000);
});

describe('T1 — mobile per-instance structural (full-multi-stack, §6.7) [T1]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    // Two mobile instances (`rider`, `driver`) — the only scenario that
    // exercises the per-instance / distinct-bundle-ID contract. Generate-only
    // (no install) so this stays a cheap T1 check.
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
    // Per-instance because catalogs and the plugin block are emitted per
    // component: a fan-out that ran once for the first instance would leave the
    // second with no catalogs and an English-only binary.
    await assertMobileI18n(scaffold, 'rider', ['en', 'en-XA'], ['en']);
    await assertMobileI18n(scaffold, 'driver', ['en', 'en-XA'], ['en']);
  });
});
