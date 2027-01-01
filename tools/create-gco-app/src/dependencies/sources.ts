import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'yaml';
import { isHttpWorker, type Component } from '../engine/template.js';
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
    throw new Error(`Unable to locate dependencies directory. Checked: ${candidates.join(', ')}`);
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
 * before any component is chosen, and one arrives with the mobile component.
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
 * EACH ENTRY REACHES ONLY THE PROJECTS THAT NEED IT. Its `appliesTo` says which
 * component brings the consumer the selector names, and `addComponent` inserts
 * the entry with that component (`ensurePeerAllowances`), for `create` as for
 * `add`: an entry a project does not need suppresses nothing, and names a
 * package the project does not hold. A missed insert fails an install that
 * resolves the tree afresh, loudly, under `strictPeerDependencies: true`.
 */
export interface PeerAllowance {
  /** The `<consumer>><peer>` selector pnpm matches. */
  selector: string;
  /** The version range to admit for that peer. */
  allowed: string;
  /** Whether `component`'s install fails without it. */
  appliesTo: (component: Pick<Component, 'type' | 'role'>) => boolean;
  /** Why the conflict exists and cannot be resolved by upgrading. */
  reason: string;
  /** The external fact whose change retires this entry. */
  expiry: string;
}

/**
 * The waivers, in emission order. Measured on a scrubbed resolution with the
 * maturity gate armed; see each entry's `reason`.
 */
export const PEER_ALLOWANCES: readonly PeerAllowance[] = [
  {
    selector: 'eslint-plugin-jsx-a11y>eslint',
    allowed: '10',
    appliesTo: ({ type }) => type === 'website',
    reason:
      'the default catalog sits on ESLint 10 ahead of its plugin ecosystem; ' +
      'eslint-plugin-jsx-a11y@6.10.2 is the newest published and still peers ESLint 9.',
    expiry: 'retire when eslint-plugin-jsx-a11y publishes a release peering eslint 10.',
  },
  {
    selector: 'openapi-typescript>typescript',
    allowed: '6',
    appliesTo: isHttpWorker,
    reason:
      'the default catalog sits on TypeScript 6 ahead of openapi-typescript, whose ' +
      'peer range stops at 5.',
    expiry: 'retire when openapi-typescript widens its typescript peer onto 6.',
  },
  {
    selector: 'react-native-css-interop>tailwindcss',
    allowed: '4',
    appliesTo: ({ type }) => type === 'mobile',
    reason:
      'uniwind pulls react-native-css-interop@0.2.6 transitively, and that release peers ' +
      'tailwindcss ~3 against a Tailwind 4 workspace. 0.2.6 is the NEWEST published, so ' +
      'the stale range cannot be cleared by upgrading — the constraint is stuck upstream. ' +
      'It has nothing to do with Expo.',
    expiry:
      'retire when react-native-css-interop publishes a release whose tailwindcss peer ' +
      'admits 4, or when uniwind stops depending on it.',
  },
];

/** The {@link PEER_ALLOWANCES} the installs of `components` need, in emission order. */
export function peerAllowancesFor(components: readonly Pick<Component, 'type' | 'role'>[]): PeerAllowance[] {
  return PEER_ALLOWANCES.filter(({ appliesTo }) => components.some(appliesTo));
}

/**
 * A package whose install script the workspace rules on (`allowBuilds`) only with the component that brings it. The
 * rulings every project carries are in `templates/root/pnpm-workspace.yaml.eta`.
 */
export interface BuildApproval {
  name: string;
  /** Whether the script runs. An unruled one stops the install either way. */
  allowed: boolean;
  appliesTo: (component: Pick<Component, 'type'>) => boolean;
  /** What the script does, and why it is allowed or refused. */
  reason: string;
}

const isMobile = ({ type }: Pick<Component, 'type'>): boolean => type === 'mobile';

/** The per-component rulings, in emission order. */
export const BUILD_APPROVALS: readonly BuildApproval[] = [
  {
    name: '@sentry/cli',
    allowed: true,
    appliesTo: isMobile,
    reason:
      "The mobile app's crash reporting: @sentry/react-native pulls this native CLI in, and the app declares it, " +
      "because a release build's Sentry upload runs it.",
  },
  {
    name: '@parcel/watcher',
    allowed: false,
    appliesTo: isMobile,
    reason:
      "Jest 30's file watcher (jest-haste-map, the mobile app's test runner). Its install script only compiles from " +
      'source when no prebuilt binary matches; the prebuilt ships as an optional dependency, so the build stays off.',
  },
  {
    name: 'react-native-reanimated',
    allowed: true,
    appliesTo: isMobile,
    reason:
      'react-native-reanimated 4 and its worklets runtime build natively; gluestack-ui brings them to the mobile app ' +
      '(Overlay and Toast animations, through @legendapp/motion).',
  },
  {
    name: 'react-native-worklets',
    allowed: true,
    appliesTo: isMobile,
    reason: 'The worklets runtime react-native-reanimated 4 runs on.',
  },
];

/** The {@link BUILD_APPROVALS} the installs of `components` need, in emission order. */
export function approvalsFor(components: readonly Pick<Component, 'type'>[]): BuildApproval[] {
  return BUILD_APPROVALS.filter(({ appliesTo }) => components.some(appliesTo));
}

/**
 * The packages one release of which serves the whole tree, the catalog's: i18n-cli and i18n declare them by range, so
 * without a `catalog:` override i18n-cli resolves newer copies than the app's. Every project carries these overrides,
 * so its catalog holds each package they point at whether or not a manifest names it.
 */
export const CATALOG_OVERRIDES: readonly { selector: string; name: string }[] = [
  ...['datetimeformat', 'listformat', 'numberformat', 'pluralrules', 'relativetimeformat'].map((part) => ({
    selector: `@formatjs/intl-${part}`,
    name: `@formatjs/intl-${part}`,
  })),
  { selector: '@galanov-and-co/i18n-cli>@galanov-and-co/i18n', name: '@galanov-and-co/i18n' },
];

/** What a floor reads of a component. `role` tells a worker that hosts Durable Objects from one that serves HTTP. */
export interface FlooredComponent {
  type: string;
  role?: string;
}

/**
 * A top-level `overrides` entry emitted into the generated workspace: an
 * emergency vulnerability floor under portfolio/rules/frontend/security.md §3,
 * used only where a parent pins the vulnerable version EXACTLY, so no range in
 * the scaffold admits the fix.
 *
 * EMITTED ONLY TO A PROJECT THAT RESOLVES THE VULNERABLE COPY, NOT
 * UNCONDITIONALLY — each entry's `appliesTo` says which shapes do, and
 * {@link overridesFor} is the one place that applies it.
 * `addComponent` and `addDatabase` insert any that are missing on every
 * component and every database that brings them (today: every database)
 * (`ensureDependencyOverrides`), for `create` as for `add`:
 * `pnpm-workspace.yaml` is rendered once, without them, and amended after.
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
  appliesTo: (
    components: readonly FlooredComponent[],
    databases: readonly { type: string }[],
  ) => boolean;
}

/** A component or any database: every shape whose packages lint with ESLint. */
const anyComponentOrDatabase = (
  components: readonly FlooredComponent[],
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

const DOMUTILS_ADVISORIES =
  'domutils 4.1.0 is the first release clear of GHSA-67qx-9g9r-35qr, GHSA-42h4-gpjh-8xhf, GHSA-qx47-vpjg-465w, ' +
  'GHSA-pvqx-4ghw-x6gp, GHSA-5pwf-qwq7-cwxj and GHSA-f3vc-4w2g-4762 (CPU or stack exhaustion on nested documents, ' +
  'up to 4.0.2).';

const CSS_SELECT_REASON =
  `${DOMUTILS_ADVISORIES} css-select 5 and 6 declare domutils ^3 and call its \`isTag\`, which 4 dropped, so ` +
  'css-select itself moves to 7, which declares domutils ^4 and css-what ^8.';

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
  // calls glob 7's default export, which glob 15 lacks, so its glob 7 is
  // cleared by moving test-exclude 6 itself to 7 (below).
  ...[
    '@jest/reporters@30',
    'jest-config@30',
    'jest-runtime@30',
    '@sentry/bundler-plugins@10',
    'test-exclude@7',
  ].map((parent): DependencyOverride => ({
    selector: `${parent}>glob`,
    floor: '^15.0.5',
    reason:
      'glob 15.0.5 is the first release clear of GHSA-3g3m-2fjr-6pw4 (AbortSignal cancellation bypass, 9.0.0 up to ' +
      '14.0.2), GHSA-c6wh-w8c3-cv3g (absolute `ignore` pattern bypassed when root/cwd holds braces, below 14.0.6) ' +
      'and GHSA-ph72-6qx5-m2gq (an `includeChildMatches: false` ignore built from an unescaped directory name, ' +
      '10.4.0 below 15.0.5); 15.0.14, in range, also clears GHSA-w4g8-mp59-hhc3 (`childrenIgnored()` bypassed on a ' +
      'literal path prefix). The parent ranges admit 13 or 10 only. Each parent ' +
      'calls only `glob()` or `glob.sync()` with `cwd`, `nodir`, `dot`, `posix`, `absolute`, `root`, ' +
      '`windowsPathsNoEscape` and relative `ignore` patterns, which 15 keeps: it drops the stream functions. 15 ' +
      'depends on minimatch ^11, which clears GHSA-g3hv-75wg-m249 on the same path.',
    expiry:
      parent === 'test-exclude@7'
        ? 'retire when a fresh, gated, override-free scaffold with a mobile app resolves no glob below ' +
          '15.0.5 (GHSA-3g3m-2fjr-6pw4, GHSA-c6wh-w8c3-cv3g, GHSA-ph72-6qx5-m2gq) under any test-exclude 7. test-exclude 7 declares glob ^10.4.1 and 8.0.0 ' +
          'declares ^13.0.6, both inside it, so a parent move to test-exclude 8 re-scopes this floor ' +
          'to test-exclude@8 rather than retiring it.'
        : `retire when a fresh, gated, override-free scaffold with a mobile app resolves ${parent} with glob >= 15.0.5.`,
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  })),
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
    expiry: 'retire when no babel-plugin-istanbul in the tree declares test-exclude below 7.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  // A website's astro brings svgo 4, which declares css-what ^7 and css-select ^6.
  {
    selector: 'svgo@4>css-what',
    floor: '^8.1.0',
    reason:
      `${CSS_WHAT_ADVISORIES} svgo 4.1.0 (the newest, under astro) declares css-what ^7. css-what 8.0.0's only ` +
      "breaking change is ESM-only (Node >= 20.19): svgo's ESM build imports it, and its CommonJS build loads it " +
      "through Node's require(esm).",
    expiry: 'retire when the svgo in the tree declares css-what >= 8.1.0.',
    appliesTo: (components) => components.some((c) => c.type === 'website'),
  },
  {
    selector: 'svgo@4>css-select',
    floor: '^7.0.0',
    reason: `${CSS_SELECT_REASON} svgo 4.1.0 (the newest, under astro) declares css-select ^6 and passes its own adapter.`,
    expiry: 'retire when the svgo in the tree declares css-select >= 7.',
    appliesTo: (components) => components.some((c) => c.type === 'website'),
  },
  {
    // The postcss-html 2 of the websites and the UI library.
    selector: 'htmlparser2@9>domutils',
    floor: '^4.1.2',
    reason:
      `${DOMUTILS_ADVISORIES} htmlparser2 9 (under postcss-html 2, the newest) declares domutils ^3 and only ` +
      're-exports it and calls its `getFeed`, which 4 keeps.',
    expiry: 'retire when no htmlparser2 9 remains in the tree.',
    appliesTo: (components) => components.some((c) => c.type === 'website'),
  },
  {
    // A mobile app's react-native-svg, whose `SvgCss` and `SvgCssUri` select
    // elements through css-select.
    selector: 'react-native-svg@15>css-select',
    floor: '^7.0.0',
    reason:
      `${CSS_SELECT_REASON} react-native-svg 15.16.2 (the newest) declares css-select ^5 and passes its own adapter. ` +
      'css-select 7 is ESM-only: Metro resolves its `default` export and Babel compiles it into the app bundle.',
    expiry: 'retire when the react-native-svg in the tree declares css-select >= 7.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  // A mobile app's jest-expo > jest-environment-jsdom 30, which declares both parents.
  ...['jsdom@26', '@types/jsdom@21'].map((parent): DependencyOverride => ({
    selector: `${parent}>parse5`,
    floor: '^8.1.1',
    reason:
      'parse5 8.1.1 is the first release clear of GHSA-wp8c-jm64-5g84 (uncaught RangeError on two consecutive low ' +
      'surrogates, 7.0.0 below 8.1.1), and jsdom 26 and its types declare parse5 ^7. parse5 8 is ESM-only: ' +
      "jsdom 26 loads it through Node's require(esm).",
    expiry: `retire when no ${parent} in the tree declares parse5 below 8.1.1.`,
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  })),
  {
    // The orval of an API's OpenAPI package and of a mobile app's client.
    selector: 'js-yaml@4',
    floor: '^4.3.3',
    reason:
      'js-yaml 4.3.3 is the first 4.x release clear of GHSA-2xrw-5p2q-h55j (a crafted document exhausts the parser, ' +
      '4.0.0 below 4.3.3). orval 8.57.0 (the newest) pins js-yaml 4.3.2 exactly.',
    expiry: 'retire when the orval in the tree declares js-yaml >= 4.3.3.',
    appliesTo: (components) =>
      components.some(
        (c) => c.type === 'go' || c.type === 'mobile' || (c.type === 'worker' && c.role !== 'durable-object'),
      ),
  },
  {
    // The miniflare of wrangler and @cloudflare/vitest-plugin.
    selector: 'ws@8',
    floor: '^8.23.4',
    reason:
      'ws 8.23.4 is the first 8.x release clear of GHSA-25qv-j4h4-x525 and GHSA-8862-65x6-997w (8.0.0 below 8.23.4) ' +
      'and GHSA-rx28-c24h-x234 and GHSA-w7p6-25gg-jppr (below 8.23.2): a peer exhausts memory or stops the process. ' +
      'miniflare 5.20261217.1 (the newest) pins ws 8.23.1 exactly.',
    expiry: 'retire when every miniflare in the tree declares ws >= 8.23.4.',
    appliesTo: (components, databases) =>
      components.some((c) => c.type === 'website' || c.type === 'worker') || databases.some((d) => d.type === 'd1'),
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
 * The css-what floor: measured on 2026-12-11 by `pnpm why -r css-what` on a
 * fresh create-gco-app 10.2.0 scaffold. A website resolves css-what 7.0.0
 * through astro > svgo 4.1.0, so it arrives with a website only.
 *
 * The css-select and domutils floors: measured on 2026-12-23 by an OSV scan of
 * a fresh scaffold with a website and a mobile app. Without them it resolves
 * domutils 3.2.2 through svgo 4.1.0 > css-select 6.0.0 and postcss-html 2.0.1 >
 * htmlparser2 9.1.0 (a website), and react-native-svg 15.16.0 > css-select 5.2.2
 * (a mobile app).
 *
 * The test-exclude floor: measured on 2026-12-11 by `pnpm why -r glob` on a
 * fresh create-gco-app 10.2.0 scaffold with a mobile app: glob 7.2.3 through
 * @react-native/jest-preset 0.88.1 > babel-jest 29.7.0 > babel-plugin-istanbul
 * 6.1.1 > test-exclude 6.0.0, beside Jest 30's babel-plugin-istanbul 8.0.0 >
 * test-exclude 7.0.2. It arrives with a mobile app only.
 *
 * The parse5 floors: measured on 2026-12-22 by `pnpm why -r parse5` on a fresh
 * create-gco-app 10.6.1 scaffold with a mobile app: 7.3.0, only under the
 * jsdom 26.1.0 and @types/jsdom 21.1.7 that jest-expo's jest-environment-jsdom
 * brings. They arrive with a mobile app only.
 *
 * The js-yaml and ws floors: measured on 2027-01-01 by an OSV scan of a fresh create-gco-app 13.2.1 scaffold per
 * shape. An HTTP worker, a go service and a mobile app, internal or not, each resolve js-yaml 4.3.2 through orval
 * 8.52.0; a worker that hosts Durable Objects, a website and a database alone do not. A website, either kind of
 * worker and a D1 database each resolve ws 8.23.1 through miniflare; a go service, a mobile app and a Postgres
 * database alone do not.
 */
export function overridesFor(
  components: readonly FlooredComponent[],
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
  /** The `catalog:` overrides every project carries: {@link CATALOG_OVERRIDES}. */
  catalogOverrides: typeof CATALOG_OVERRIDES;
  /**
   * The corepack version every Node `Dockerfile.eta` installs into its base
   * image. A toolchain pin for the image builder rather than a project
   * dependency — see `./toolchain.ts` for why it lives here.
   */
  corepackVersion: string;
  /**
   * The root `packageManager` every scaffold pins, `pnpm@<version>+sha512.<hash>`.
   * Read from `dependencies/package-manager/package.json`, a real manifest so
   * Renovate's npm manager moves it, hash included, in the same pull request as
   * this repository's root pin (an `.eta` template is parsed by no manager).
   */
  packageManager: string;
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

async function loadCatalogs(): Promise<Pick<TemplateDependencies, 'catalog' | 'catalogs'>> {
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

/**
 * An exact pnpm with the sha512 corepack verifies. A range, a bare version or
 * another hash would let a scaffold's CI and images install a pnpm nobody
 * checked, so anything else is refused rather than rendered.
 */
const PACKAGE_MANAGER_PIN =
  /^pnpm@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\+sha512\.[0-9a-f]{128}$/;

/** The `packageManager` of the manifest `content` read from `sourcePath`, refused unless it is an exact pnpm pin. */
export function parsePackageManager(content: string, sourcePath: string): string {
  const value = (JSON.parse(content) as { packageManager?: unknown }).packageManager;
  if (typeof value !== 'string' || !PACKAGE_MANAGER_PIN.test(value)) {
    throw new Error(
      `${sourcePath}: packageManager must be pnpm@<x.y.z>+sha512.<128 hex>, got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

async function loadPackageManager(): Promise<string> {
  const manifestPath = path.join(DEPENDENCIES_DIR, 'package-manager', 'package.json');
  return parsePackageManager(await readFile(manifestPath, 'utf-8'), manifestPath);
}

function requireCatalogVersion(catalog: Record<string, string>, packageName: string): string {
  const version = catalog[packageName];
  if (!version) {
    throw new Error(`Missing catalog dependency source for ${packageName}`);
  }
  return version;
}

async function loadDependencySources(): Promise<TemplateDependencies> {
  const [{ catalog, catalogs }, go, compatibility, packageManager] = await Promise.all([
    loadCatalogs(),
    loadGoSource(),
    loadCompatibilityDate(),
    loadPackageManager(),
  ]);

  return {
    catalog,
    catalogs,
    catalogOverrides: CATALOG_OVERRIDES,
    corepackVersion: COREPACK_VERSION,
    packageManager,
    go,
    compatibility,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
