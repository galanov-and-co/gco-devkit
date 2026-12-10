import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'yaml';
import { COREPACK_VERSION } from './toolchain.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEPENDENCIES_DIR = resolveDependenciesDir();

function resolveDependenciesDir(): string {
  const candidates = [
    // Source/tests run from src/dependencies/sources.ts.
    path.resolve(__dirname, '../../dependencies'),
    // Keep a fallback for any future compiled layout.
    path.resolve(__dirname, '../dependencies'),
  ];

  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      `Unable to locate dependencies directory. Checked: ${candidates.join(', ')}`,
    );
  }

  return found;
}

export interface GoRequire {
  module: string;
  version: string;
}

/**
 * One `peerDependencyRules.allowedVersions` waiver emitted into the generated
 * workspace.
 *
 * `strictPeerDependencies: true` turns a peer skew into a failed install, which
 * is the point — but three peer conflicts already exist in the default catalog
 * before any component is chosen, the website component brings four more (the
 * OpenTelemetry 2.x SDK against api 1.10, one per capping package), and one
 * arrives with the mobile component.
 * Without a waiver each is a scaffold that cannot install at all, so these are
 * emitted rather than discovered by whoever runs `pnpm install` first.
 *
 * EVERY ENTRY IS A SUPPRESSION AND OWES A RETIREMENT CONDITION
 * (`portfolio/rules/devops/security-scanning.md` §6), so each carries the
 * external fact whose change makes it unnecessary. None of them is Expo-related
 * — that is the measured result, not an aspiration: the Expo family, fully
 * gated under the split catalogs, is peer-clean in both trees.
 *
 * THE `expiry` FIELD IS STILL CHECKED BY A HUMAN — but it is no longer the ONLY
 * thing watching these entries, and this docblock said otherwise for as long as
 * that was true. `check-stale-overrides` now reads the emitted
 * `pnpm-workspace.yaml` — the `overrides` block and the `allowedVersions`
 * entries alike — and reports any entry a scrubbed re-resolution shows to be
 * suppressing nothing (gco-devkit#191). It judges the `allowedVersions` half only
 * while `strictPeerDependencies: true` is set in the same file, because with the
 * flag off removing an allowance can never fail resolution and every entry would
 * report stale; when it skips that half it says so and names what it left
 * unjudged.
 *
 * The two questions are different, which is why `expiry` survives: the checker
 * asks "does this suppress something today", and `expiry` records the upstream
 * fact whose change makes the entry unnecessary. An entry can still be
 * load-bearing while its recorded expiry has already come true.
 *
 * `mobileOnly` RECORDS which allowance the mobile component adds; it does NOT
 * gate emission, and it cannot. `pnpm-workspace.yaml` is rendered by
 * `writeInitialConfigs` with `components: []` — deliberately, so the `add` path
 * amends one file rather than re-rendering it — so no component signal exists at
 * that point and none arrives later, because `updateWorkspace` edits the YAML
 * document instead of re-running this template. The file's `allowBuilds` block
 * already resolves the same problem the same way, listing the React Native
 * native builds unconditionally and saying they are harmless without a mobile
 * app. So every allowance ships into every project, mobile or not: emitting
 * the mobile one everywhere is inert (`allowedVersions` matches on
 * `<consumer>><peer>`, and `react-native-css-interop` is absent from a project
 * with no mobile app), while emitting it conditionally would put the same data
 * behind two writers — this template and the `add` path's YAML amender — and a
 * missed amendment fails OPEN, as an install that cannot resolve.
 */
export interface PeerAllowance {
  /** The `<consumer>><peer>` selector pnpm matches. */
  selector: string;
  /** The version range to admit for that peer. */
  allowed: string;
  /** Only emitted when the project declares a mobile component. */
  mobileOnly: boolean;
  /** Why the conflict exists and cannot be resolved by upgrading. */
  reason: string;
  /** The external fact whose change retires this entry. */
  expiry: string;
}

/**
 * The OpenTelemetry 2.x SDK packages whose `@opentelemetry/api` peer stops below
 * 1.10 — each one its own `<consumer>><peer>` allowance below (gco-devkit#1098).
 */
const OTEL_2X_API_CONSUMERS = [
  '@opentelemetry/core',
  '@opentelemetry/resources',
  '@opentelemetry/sdk-trace',
  '@opentelemetry/sdk-trace-base',
] as const;

/**
 * The waivers, in emission order. Measured on a scrubbed resolution with the
 * maturity gate armed; see each entry's `reason`.
 */
export const PEER_ALLOWANCES: readonly PeerAllowance[] = [
  {
    selector: 'eslint-plugin-jsx-a11y>eslint',
    allowed: '10',
    mobileOnly: false,
    reason:
      'the default catalog sits on ESLint 10 ahead of its plugin ecosystem; ' +
      'eslint-plugin-jsx-a11y@6.10.2 is the newest published and still peers ESLint 9.',
    expiry: 'retire when eslint-plugin-jsx-a11y publishes a release peering eslint 10.',
  },
  {
    selector: 'eslint-plugin-react>eslint',
    allowed: '10',
    mobileOnly: false,
    reason: 'same ESLint 10 lead; eslint-plugin-react@7.37.5 is the newest published.',
    expiry: 'retire when eslint-plugin-react publishes a release peering eslint 10.',
  },
  {
    selector: 'openapi-typescript>typescript',
    allowed: '6',
    mobileOnly: false,
    reason:
      'the default catalog sits on TypeScript 6 ahead of openapi-typescript, whose ' +
      'peer range stops at 5.',
    expiry: 'retire when openapi-typescript widens its typescript peer onto 6.',
  },
  {
    selector: 'react-native-css-interop>tailwindcss',
    allowed: '4',
    mobileOnly: true,
    reason:
      'uniwind pulls react-native-css-interop@0.2.6 transitively, and that release peers ' +
      'tailwindcss ~3 against a Tailwind 4 workspace. 0.2.6 is the NEWEST published, so ' +
      'the stale range cannot be cleared by upgrading — the constraint is stuck upstream. ' +
      'It is the only allowance the mobile component adds, and it has nothing to do with Expo.',
    expiry:
      'retire when react-native-css-interop publishes a release whose tailwindcss peer ' +
      'admits 4, or when uniwind stops depending on it.',
  },
  ...OTEL_2X_API_CONSUMERS.map(
    (consumer): PeerAllowance => ({
      selector: `${consumer}>@opentelemetry/api`,
      allowed: '1.10',
      mobileOnly: false,
      reason:
        `${consumer} 2.x caps its @opentelemetry/api peer below 1.10 (only the 3.x line takes ` +
        'api 1.10), and @sentry/node 10 depends on the 2.x line; the websites reach it ' +
        'through lighthouse -> @sentry/node, which lighthouse imports only when error reporting ' +
        'is enabled. api 1.10 adds to the API and SDK 2.x drops the new complex attribute values ' +
        'with a warning, so the pair runs (gco-devkit#1098).',
      expiry:
        `retire when ${consumer} publishes a 2.x release whose api peer admits 1.10, or when ` +
        'nothing in a fresh scaffold resolves its 2.x line (lighthouse moves to @sentry/node 11, ' +
        'which no longer depends on the OpenTelemetry SDK).',
    }),
  ),
];

/**
 * A top-level `overrides` entry emitted into the generated workspace: an
 * emergency vulnerability floor under portfolio/rules/frontend/security.md §3,
 * used only where a parent pins the vulnerable version EXACTLY, so no range in
 * the scaffold admits the fix.
 *
 * EMITTED ONLY TO A PROJECT THAT RESOLVES THE VULNERABLE COPY, NOT
 * UNCONDITIONALLY — each entry's `appliesTo` says which shapes do, and
 * {@link overridesFor} is the one place that applies it.
 * `create` renders the entries when it is asked for either; `add` inserts any
 * that are missing on every component and every database that brings them
 * (today: every database) (`ensureDependencyOverrides`), because
 * `pnpm-workspace.yaml` is rendered once and later amended, never re-rendered.
 *
 * RETIREMENT IS BY HAND, HERE. The scaffold's weekly `check-overrides.yml` job
 * removes a stale entry from a DOWNSTREAM project only under some checker
 * versions and shapes (gco-devkit#593 plan, "Retirement cells"; gco-devkit#613),
 * and it never touches this list. Delete an entry when its `expiry` condition
 * holds.
 */
export interface DependencyOverride {
  /** The override key pnpm matches, `name` or `name@range`. */
  selector: string;
  /** The version floor the selector is forced up to. */
  floor: string;
  /** Why the override exists and why no range can fix it. */
  reason: string;
  /** The external fact whose change retires this entry (as `PeerAllowance.expiry`). */
  expiry: string;
  /**
   * Whether a project with these components and databases resolves the
   * vulnerable copy. {@link overridesFor} emits the entry only then: an entry a
   * project does not resolve grades NOT USED, and the weekly
   * `check-overrides.yml --apply` strips it.
   */
  appliesTo: (components: readonly { type: string }[], databases: readonly { type: string }[]) => boolean;
}

/** A component or any database: every shape whose packages lint with ESLint. */
const anyComponentOrDatabase = (
  components: readonly { type: string }[],
  databases: readonly { type: string }[],
): boolean => components.length > 0 || databases.length > 0;

const MINIMATCH_REASON =
  'minimatch 11.0.10 is the first release clear of GHSA-g3hv-75wg-m249 (inefficient regular ' +
  'expression complexity, below 11.0.1), GHSA-cf2h-pxjq-68xw (quadratic wildcard compile time, ' +
  '11.0.0 below 11.0.7), GHSA-hqmv-qgp3-jx75 (pattern cache memory exhaustion, 11.0.3 below ' +
  '11.0.8), GHSA-c859-jr93-m5j4 (`escape()` mismatch, 7.4.0 below 11.0.8) and GHSA-3924-r96c-gp9w ' +
  "(proto key bypassing the shared matcher cache's weighting, 11.0.6 below 11.0.10), and no 10.x fix " +
  'exists. The parent ranges admit 10 only. Scoped to parents that call nothing minimatch 11 removed (`makeRe`, ' +
  '`Minimatch#regexp`, `AST`, `debug`): a bare `minimatch` key would also move ' +
  'eslint-plugin-import-x 4.17.1, which calls `makeRe` (gco-devkit#1172).';

const CSS_WHAT_ADVISORIES =
  'css-what 8.1.0 is the first release clear of GHSA-2xp8-p559-r942 (`parse()` stack overflow on deeply nested ' +
  'selectors, 2.0.0 below 8.1.0), GHSA-9j36-46c5-8qff (`stringify()` stack overflow, 3.0.0 below 8.1.0) and ' +
  'GHSA-4x64-245j-54h4 (raw CSS delimiters accepted and re-emitted in selectors, 3.0.0 below 8.1.0).';

/** The overrides, in emission order. */
export const DEPENDENCY_OVERRIDES: readonly DependencyOverride[] = [
  // `eslint@10` and `@eslint/config-array@0.23`: a mobile app also resolves
  // eslint 9 → config-array 0.21, which call minimatch 3's default export, so
  // an unversioned parent would break its lint. minimatch 3 has no advisory.
  ...['eslint@10', '@eslint/config-array@0.23', '@typescript-eslint/typescript-estree'].map(
    (parent): DependencyOverride => ({
      selector: `${parent}>minimatch`,
      floor: '^11.0.10',
      reason: MINIMATCH_REASON,
      expiry: `retire when a fresh, gated, override-free scaffold resolves ${parent} with minimatch >= 11.0.10.`,
      appliesTo: anyComponentOrDatabase,
    }),
  ),
  {
    selector: '@expo/fingerprint>minimatch',
    floor: '^11.0.10',
    reason: MINIMATCH_REASON,
    expiry:
      'retire when a fresh, gated, override-free scaffold with a mobile app resolves ' +
      '@expo/fingerprint with minimatch >= 11.0.10.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  // The mobile app's Jest 30 and Sentry parents, which declare glob below 14:
  // `@jest/reporters`, `jest-config` and `jest-runtime` 30.5 and
  // `@sentry/bundler-plugins` 10.75 at ^13, `test-exclude` 7 (Jest's coverage,
  // through babel-plugin-istanbul) at ^10. Each is versioned: test-exclude 6
  // calls glob 7's default export, which glob 14 dropped, so its glob 7 is
  // cleared by moving test-exclude 6 itself to 7 (below).
  ...['@jest/reporters@30', 'jest-config@30', 'jest-runtime@30', '@sentry/bundler-plugins@10', 'test-exclude@7'].map(
    (parent): DependencyOverride => ({
      selector: `${parent}>glob`,
      floor: '^14.0.6',
      reason:
        'glob 14.0.6 is the first release clear of both GHSA-3g3m-2fjr-6pw4 (AbortSignal cancellation ' +
        'bypass, glob 9.0.0 up to 14.0.2) and GHSA-c6wh-w8c3-cv3g (absolute `ignore` pattern bypassed ' +
        'when root/cwd holds braces, every version below 14.0.6), and the parent ranges admit 13 or 10 only. Each parent ' +
        'calls only `glob()` or `glob.sync()` with `cwd`, `nodir`, `dot`, `posix`, `absolute`, `root`, ' +
        '`windowsPathsNoEscape` and relative `ignore` patterns, which 14 keeps; 14 depends on ' +
        'minimatch ^11, which clears GHSA-g3hv-75wg-m249 on the same path.',
      expiry:
        parent === 'test-exclude@7'
          ? 'retire when a fresh, gated, override-free scaffold with a mobile app resolves no glob below ' +
            '14.0.6 (GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g) under any test-exclude 7. test-exclude 7 declares glob ^10.4.1 and 8.0.0 ' +
            'declares ^13.0.6, both inside it, so a parent move to test-exclude 8 re-scopes this floor ' +
            'to test-exclude@8 rather than retiring it.'
          : `retire when a fresh, gated, override-free scaffold with a mobile app resolves ${parent} with glob >= 14.0.6.`,
      appliesTo: (components) => components.some((c) => c.type === 'mobile'),
    }),
  ),
  {
    // `@7`: without the `babel-plugin-istanbul@6>test-exclude` floor below, the
    // tree would also hold test-exclude 6, which calls minimatch 3's default export.
    selector: 'test-exclude@7>minimatch',
    floor: '^11.0.10',
    reason: MINIMATCH_REASON,
    expiry:
      'retire when a fresh, gated, override-free scaffold with a mobile app resolves no minimatch ' +
      'from 7.0.0 below 11.0.10 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-3924-r96c-gp9w) as a ' +
      'direct dependency ' +
      'of any test-exclude; ' +
      'the minimatch 9 that glob 10 ' +
      'brings under test-exclude 7 belongs to the glob floor. test-exclude 7.0.2 and 8.0.0 both ' +
      'declare minimatch ^10.2.2, inside it, so a parent move to test-exclude 8 re-scopes this ' +
      'floor to test-exclude@8 rather than retiring it.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  {
    // A mobile app's @react-native/jest-preset, through babel-jest 29.
    selector: 'babel-plugin-istanbul@6>test-exclude',
    floor: '^7.0.2',
    reason:
      'glob 14.0.6 is the first release clear of GHSA-c6wh-w8c3-cv3g (absolute `ignore` pattern bypassed when ' +
      'root/cwd holds braces, every version below 14.0.6). glob 7.2.3 arrives through @react-native/jest-preset > ' +
      'babel-jest 29.7.0 > babel-plugin-istanbul 6.1.1 > test-exclude 6.0.0, which declares glob ^7.1.4 and calls ' +
      "its callback API and minimatch 3's default export, so glob cannot move under it. Every babel-plugin-istanbul " +
      'up to 7.0.1 declares test-exclude ^6.0.0. test-exclude 7 keeps the class and `shouldInstrument()` that the ' +
      "plugin calls, imports glob's and minimatch's named exports, and falls under the test-exclude 7 glob and " +
      'minimatch floors above.',
    expiry:
      'retire when no babel-plugin-istanbul in the tree declares test-exclude below 7.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  {
    selector: 'satori>fflate',
    floor: '^0.7.5',
    reason:
      'fflate 0.7.5 is the first 0.7.x clear of GHSA-px8p-9vwx-vf98 (fixed 0.7.5). Every satori ' +
      'from 0.33.5, the first clear of GHSA-wx4j-mvgx-mqwp, pins fflate 0.7.3 exactly, so no ' +
      'in-range update reaches the fix.',
    expiry: 'retire when a satori release in the catalog range declares fflate >= 0.7.5.',
    appliesTo: (components) => components.some((c) => c.type === 'website'),
  },
  {
    // A website's Lighthouse CI. Scoped to @lhci/cli: lighthouse itself depends
    // on chrome-launcher 1.x, which the override must not move.
    selector: '@lhci/cli>chrome-launcher',
    floor: '^0.15.2',
    reason:
      'glob 14.0.6 is the only release clear of GHSA-c6wh-w8c3-cv3g (absolute `ignore` pattern ' +
      'bypassed when root/cwd holds braces, every version below 14.0.6). glob 7.2.3 arrives through ' +
      '@lhci/cli 0.16.1 (the newest) > chrome-launcher 0.13.4 > rimraf 3, which calls glob 7\'s ' +
      'callback API, so glob itself cannot move. chrome-launcher 0.14.0 dropped rimraf for fs.rm, and ' +
      "@lhci/cli's `^0.13.4` admits no 0.14+. lhci calls only `Launcher.getInstallations()`, which " +
      '0.15.2 (the newest CommonJS release) still exports.',
    expiry: 'retire when the @lhci/cli in the catalog declares chrome-launcher >= 0.14.0.',
    appliesTo: (components) => components.some((c) => c.type === 'website'),
  },
  // A website's astro brings svgo 4, which declares css-what ^7 both itself and
  // through css-select 6. Versioned parents: each key moves css-what under the
  // one parent line it names.
  ...(
    [
      ['svgo@4', 'retire when the svgo in the tree declares css-what >= 8.1.0.'],
      ['css-select@6', 'retire when no css-select 6 in the tree declares css-what below 8.1.0.'],
    ] as const
  ).map(
    ([parent, expiry]): DependencyOverride => ({
      selector: `${parent}>css-what`,
      floor: '^8.1.0',
      reason:
        `${CSS_WHAT_ADVISORIES} svgo 4.1.0 (the newest, under astro) and its css-select 6.0.0 both declare css-what ^7. ` +
        "css-what 8.0.0's only breaking change is ESM-only (Node >= 20.19): svgo's and css-select's ESM builds import " +
        "it, and their CommonJS builds load it through Node's require(esm). css-select 7 takes css-what 8 but also new " +
        'domhandler, domutils, nth-check and boolbase majors, so only css-what moves, and only under these two parents.',
      expiry,
      appliesTo: (components) => components.some((c) => c.type === 'website'),
    }),
  ),
  {
    // A mobile app's react-native-svg, whose `SvgCss` and `SvgCssUri` select
    // elements through css-select 5.
    selector: 'css-select@5>css-what',
    floor: '^8.1.0',
    reason:
      `${CSS_WHAT_ADVISORIES} react-native-svg 15.16.2 (the newest) declares css-select ^5.1.0, and css-select 5.2.2 ` +
      "(the newest 5.x) declares css-what ^6.1.0. css-what 8.0.0's only breaking change is ESM-only: Metro resolves " +
      "its `default` export and Babel compiles it into the app bundle. css-select 6 still declares css-what ^7, and 7 " +
      "moves domhandler, domutils, nth-check and boolbase majors under react-native-svg, so only css-what moves.",
    expiry: 'retire when no css-select 5 in the tree declares css-what below 8.1.0.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  {
    // Version-scoped, not `miniflare>ws`: a `name@range` key is one the weekly
    // checker can grade, so it reports this floor STALE once miniflare moves.
    selector: 'ws@8',
    floor: '^8.23.0',
    reason:
      'ws 8.23.0 is the first 8.x clear of GHSA-37g9-w4hg-h9qr (unbounded automatic pong ' +
      'responses, 8.0.0 below 8.23.0). miniflare, which wrangler brings, pins ws 8.21.0 ' +
      'exactly, so no in-range update reaches the fix.',
    expiry: 'retire when the miniflare the catalog wrangler depends on declares ws >= 8.23.0.',
    appliesTo: (components, databases) =>
      components.some((c) => c.type === 'website' || c.type === 'worker') ||
      databases.some((d) => d.type === 'd1'),
  },
];

/**
 * The overrides a project with these components and databases carries: the
 * entries whose `appliesTo` holds for it.
 *
 * The minimatch floors: measured on 2026-11-11 by a gated, lockfile-only
 * resolution of a fresh scaffold per shape (gco-devkit#1172). A website, a
 * worker, a go service, a D1 and a Postgres database each resolve eslint 10,
 * @eslint/config-array 0.23 and typescript-estree with minimatch 10, so those
 * three arrive with the first component or database (`anyComponentOrDatabase`).
 * A root-only project carries no ESLint. The @expo/fingerprint minimatch floor
 * arrives with a mobile app only.
 *
 * The mobile glob and test-exclude minimatch floors: measured on 2026-11-18 by
 * `pnpm why -r glob` and `pnpm why -r minimatch` on fresh gated Expo SDK 58
 * scaffolds, mobile alone and mobile with a website: the same five glob
 * parents and test-exclude 7 in both, so they arrive with a mobile app only.
 * @expo/fingerprint 0.21 (SDK 58) has no glob dependency, so it carries no
 * glob floor.
 *
 * The fflate floor: measured on 2026-11-19 by `pnpm why -r fflate` on a
 * published scaffold with every component type and a D1 database. fflate's
 * only parents are satori, a website devDependency, and satori's
 * @shuding/opentype.js, whose ^0.7.3 admits the fix and takes it from the same
 * resolution, so the floor arrives with a website only.
 *
 * The chrome-launcher floor: measured on 2026-12-08 by `pnpm why -r glob@7.2.3`
 * on a fresh create-gco-app 10.1.0 scaffold with a website. Its only path is the
 * website's @lhci/cli devDependency, so the floor arrives with a website only.
 *
 * The css-what floors: measured on 2026-12-11 by `pnpm why -r css-what` on
 * fresh create-gco-app 10.2.0 scaffolds. A website resolves css-what 7.0.0
 * through astro > svgo 4.1.0, directly and through css-select 6.0.0, so those
 * two arrive with a website only. A mobile app resolves css-what 6.2.2 through
 * react-native-svg 15.16.0 > css-select 5.2.2, so that one arrives with a
 * mobile app only.
 *
 * The test-exclude floor: measured on 2026-12-11 by `pnpm why -r glob` on a
 * fresh create-gco-app 10.2.0 scaffold with a mobile app: glob 7.2.3 through
 * @react-native/jest-preset 0.88.1 > babel-jest 29.7.0 > babel-plugin-istanbul
 * 6.1.1 > test-exclude 6.0.0, beside Jest 30's babel-plugin-istanbul 8.0.0 >
 * test-exclude 7.0.2. It arrives with a mobile app only.
 *
 * The ws floor: read on 2026-12-02 from the manifests. The website, worker and
 * D1 templates each declare `wrangler`; the catalog's wrangler 4.168.0 depends
 * on miniflare 5.20261123.1-beta, which pins ws 8.21.0, as do 5.20261117.0-beta
 * (under the catalog's vitest-plugin 1.8.4, through its wrangler 4.164.0) and
 * the newest, 5.20261129.0-beta. Go, Postgres and mobile declare no wrangler.
 */
export function overridesFor(
  components: readonly { type: string }[],
  databases: readonly { type: string }[],
): DependencyOverride[] {
  return DEPENDENCY_OVERRIDES.filter((o) => o.appliesTo(components, databases));
}

export interface TemplateDependencies {
  catalog: Record<string, string>;
  /**
   * pnpm named catalogs (`catalogs:` in pnpm-workspace.yaml). Keyed by catalog
   * name (e.g. `mobile`). Members reference them via `catalog:<name>`. Isolated
   * from the default catalog so a package can pin a version that conflicts with
   * the default (e.g. mobile's ESLint 9 vs the monorepo's ESLint 10).
   */
  catalogs: Record<string, Record<string, string>>;
  /**
   * `peerDependencyRules.allowedVersions` entries emitted into the generated
   * workspace beside `strictPeerDependencies: true`. See {@link PEER_ALLOWANCES}
   * for why each one exists and what retires it.
   */
  peerAllowances: PeerAllowance[];
  /**
   * Top-level `overrides` entries emitted into the generated workspace — the
   * full list here; `writeInitialConfigs` narrows it with {@link overridesFor}.
   * See {@link DEPENDENCY_OVERRIDES} for why each one exists and what retires it.
   */
  overrides: DependencyOverride[];
  /**
   * The corepack version every Node `Dockerfile.eta` installs into its base
   * image. A toolchain pin for the image builder rather than a project
   * dependency — see `./toolchain.ts` for why it lives here.
   */
  corepackVersion: string;
  go: {
    version: string;
    requires: GoRequire[];
  };
  /** The compat date every worker's `wrangler.toml` takes (`dependencies/pnpm/compatibility-date.json`). */
  compatibility: CompatibilityDate;
  catalogVersion(packageName: string): string;
}

/**
 * `dependencies/pnpm/compatibility-date.json`: the compat date every scaffolded worker takes, a fixed date so the same
 * templates always give the same files. It is the newest date the runtime of `wrangler`, the release it was taken for,
 * supports: `workerd` is the runtime that release pins (`npm view wrangler@<wrangler> dependencies.workerd`), whose
 * version carries that date (`1.YYYYMMDD.N`); a later catalog wrangler still supports it. When a Renovate branch moves
 * the catalog's wrangler and the catalog's `@cloudflare/vitest-plugin` pins that same wrangler, the records workflow
 * (`scripts/renovate-records.mjs`) rewrites all three for the new release. A worker's tests run on the plugin's
 * wrangler, so until the two agree the record stays on the older release.
 */
export interface CompatibilityDate {
  compatibilityDate: string;
  wrangler: string;
  workerd: string;
}

interface SourceWorkspace {
  catalog?: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
}

let cachedSources: Promise<TemplateDependencies> | undefined;

async function loadCatalogs(): Promise<
  Pick<TemplateDependencies, 'catalog' | 'catalogs'>
> {
  const workspacePath = path.join(DEPENDENCIES_DIR, 'pnpm', 'pnpm-workspace.yaml');
  const content = await readFile(workspacePath, 'utf-8');
  const parsed = yaml.parse(content) as SourceWorkspace;
  return { catalog: parsed.catalog ?? {}, catalogs: parsed.catalogs ?? {} };
}

async function loadCompatibilityDate(): Promise<CompatibilityDate> {
  const datePath = path.join(DEPENDENCIES_DIR, 'pnpm', 'compatibility-date.json');
  return JSON.parse(await readFile(datePath, 'utf-8')) as CompatibilityDate;
}

async function loadGoSource(): Promise<TemplateDependencies['go']> {
  const goModPath = path.join(DEPENDENCIES_DIR, 'go', 'go.mod');
  const content = await readFile(goModPath, 'utf-8');
  const goVersion = /^go\s+(.+)$/m.exec(content)?.[1];

  if (!goVersion) {
    throw new Error(`Missing go version in ${goModPath}`);
  }

  const requireBlock = /^require\s+\(\n([\s\S]*?)\n\)$/m.exec(content)?.[1] ?? '';
  const requires = requireBlock
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'))
    .map((line) => {
      const [module, version] = line.split(/\s+/);
      if (!module || !version) {
        throw new Error(`Invalid go.mod require line in ${goModPath}: ${line}`);
      }
      return { module, version };
    });

  return { version: goVersion, requires };
}

function requireCatalogVersion(catalog: Record<string, string>, packageName: string): string {
  const version = catalog[packageName];
  if (!version) {
    throw new Error(`Missing catalog dependency source for ${packageName}`);
  }
  return version;
}

async function loadDependencySources(): Promise<TemplateDependencies> {
  const [{ catalog, catalogs }, go, compatibility] = await Promise.all([
    loadCatalogs(),
    loadGoSource(),
    loadCompatibilityDate(),
  ]);

  return {
    catalog,
    catalogs,
    peerAllowances: [...PEER_ALLOWANCES],
    overrides: [...DEPENDENCY_OVERRIDES],
    corepackVersion: COREPACK_VERSION,
    go,
    compatibility,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
