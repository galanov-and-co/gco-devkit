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
 * before any component is chosen, the frontend component brings four more (the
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
        'api 1.10), and @sentry/node 10 depends on the 2.x line; the frontends reach it ' +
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
 * the scaffold admits the fix — or a peer-pair hold on two packages one parent
 * declares, while the maturity gate admits one partner's new minor before the
 * other's ({@link COMMANDER_PAIR_REASON}).
 *
 * EMITTED ONLY TO A PROJECT THAT RESOLVES THE VULNERABLE COPY, NOT
 * UNCONDITIONALLY — each entry's `appliesTo` says which shapes do, and
 * {@link overridesFor} is the one place that applies it.
 * `create` renders the entries when it is asked for either; `add` inserts any
 * that are missing on every component and every database that brings them
 * (today: a D1) (`ensureDependencyOverrides`), because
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
  /**
   * The range the selector is forced to: a floor for a vulnerability override,
   * the agreed minor for a peer-pair hold ({@link COMMANDER_PAIR_REASON}).
   */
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

/** A component or a D1 database: every shape that resolves orval, pool-workers or wrangler. */
const anyComponentOrD1 = (components: readonly { type: string }[], databases: readonly { type: string }[]): boolean =>
  components.length > 0 || databases.some((db) => db.type === 'd1');

/** A component or any database: every shape whose packages lint with ESLint. */
const anyComponentOrDatabase = (
  components: readonly { type: string }[],
  databases: readonly { type: string }[],
): boolean => components.length > 0 || databases.length > 0;

const MINIMATCH_REASON =
  'minimatch 11.0.1 is the first release clear of GHSA-g3hv-75wg-m249 (inefficient regular ' +
  'expression complexity, all versions below 11.0.1), and no 10.x fix exists. The parent ranges ' +
  'admit 10 only. Scoped to parents that call nothing minimatch 11 removed (`makeRe`, ' +
  '`Minimatch#regexp`, `AST`, `debug`): a bare `minimatch` key would also move ' +
  'eslint-plugin-import-x 4.17.1, which calls `makeRe` (gco-devkit#1172).';

/** Any component: every shape that resolves orval (frontend, mobile and worker directly, go through openapi-toolkit). */
const anyComponent = (components: readonly { type: string }[]): boolean => components.length > 0;

/**
 * The orval commander pair. orval declares `commander` and
 * `@commander-js/extra-typings` both at `^15.0.0`, and every extra-typings
 * release peers the commander minor it was cut for with a tilde. The 7-day gate
 * ages the two independently, so between a commander minor clearing the gate
 * and the matching extra-typings clearing it a fresh scaffold resolves them
 * apart and `strictPeerDependencies` fails `pnpm install`. Measured 2026-11-14:
 * commander 15.1.0 (published 2026-11-07T01:27Z) was mature, extra-typings
 * 15.1.0 (2026-11-08T01:17Z, peer `~15.1.0`) was not, so 15.0.0 (peer
 * `~15.0.0`) met commander 15.1.0. Both halves are held, because holding only
 * commander would break the other way once extra-typings 15.1.0 clears.
 * `sources.unit.test.ts` checks the pair against the installed extra-typings.
 */
export const COMMANDER_PAIR_REASON =
  'orval declares commander and @commander-js/extra-typings at ^15.0.0, and extra-typings peers ' +
  'commander at its own minor (~15.0.0 for 15.0.0). The maturity gate admitted commander 15.1.0 ' +
  '(published 2026-11-07T01:27Z) a day before extra-typings 15.1.0 (2026-11-08T01:17Z), so a fresh ' +
  'scaffold paired extra-typings 15.0.0 with commander 15.1.0 and strictPeerDependencies failed ' +
  'the install. Both are held on 15.0.x, the minor they agree on.';

/** The commander pair's RETIRE line: the moment the lagging partner clears the 7-day gate. */
export const COMMANDER_PAIR_EXPIRY =
  'retire both entries once @commander-js/extra-typings 15.1.0 clears the 7-day maturity gate at ' +
  '2026-11-15T01:17Z and a fresh, gated, override-free scaffold resolves orval with commander and ' +
  'extra-typings on the same minor.';

/** The overrides, in emission order. */
export const DEPENDENCY_OVERRIDES: readonly DependencyOverride[] = [
  {
    // `@7`: a scaffold with a frontend also resolves undici 8 (astro → unifont),
    // which a bare `undici` key would force down onto 7.
    selector: 'undici@7',
    floor: '^7.30.1',
    reason:
      'undici 7.30.1 is the first 7.x clear of every published undici 7 advisory ' +
      '(GHSA-3wwx-pv8p-q78v and the batch beside it, fixed in 7.29.1; GHSA-xjj6-f33q-929c, ' +
      'GHSA-4qv8-2p9j-2685 and GHSA-f72v-6w45-q472, fixed in 7.30.1), and three parents pin ' +
      'a version below it exactly: orval → @scalar/json-magic 0.15.x → 7.29.1, ' +
      '@cloudflare/vitest-pool-workers 0.18.x → miniflare 4, directly and through wrangler → ' +
      '7.28.0, and wrangler → miniflare 5 → 7.29.1 (gco-devkit#593, gco-devkit#637).',
    expiry:
      'retire when a fresh, gated, override-free scaffold with every component type and a D1 ' +
      'database resolves no undici 7 below 7.30.1. That needs all three pins to move: a ' +
      "catalog @cloudflare/vitest-pool-workers floor at a release whose miniflare and wrangler " +
      'both pin undici >= 7.30.1 (none through 0.23.0), a wrangler whose miniflare does (none ' +
      'through 4.152.0), and orval 8.45.0 (json-magic ^0.16.1, which pins 7.30.1) past the ' +
      'maturity gate at 2026-11-01T12:33Z.',
    appliesTo: anyComponentOrD1,
  },
  // `eslint@10` and `@eslint/config-array@0.23`: a mobile app also resolves
  // eslint 9 → config-array 0.21, which call minimatch 3's default export, so
  // an unversioned parent would break its lint. minimatch 3 has no advisory.
  ...['eslint@10', '@eslint/config-array@0.23', '@typescript-eslint/typescript-estree'].map(
    (parent): DependencyOverride => ({
      selector: `${parent}>minimatch`,
      floor: '^11.0.1',
      reason: MINIMATCH_REASON,
      expiry: `retire when a fresh, gated, override-free scaffold resolves ${parent} with minimatch >= 11.0.1.`,
      appliesTo: anyComponentOrDatabase,
    }),
  ),
  {
    selector: '@expo/fingerprint>minimatch',
    floor: '^11.0.1',
    reason: MINIMATCH_REASON,
    expiry:
      'retire when a fresh, gated, override-free scaffold with a mobile app resolves ' +
      '@expo/fingerprint with minimatch >= 11.0.1.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  {
    selector: '@expo/fingerprint>glob',
    floor: '^14.0.3',
    reason:
      'glob 14.0.2 is the first release clear of GHSA-3g3m-2fjr-6pw4 (AbortSignal cancellation ' +
      'bypass, glob 9.0.0 up to 14.0.2). @expo/fingerprint 0.20.15, the newest of the 0.20 line ' +
      'expo 57 declares, still declares glob ^13; it calls only `glob(pattern, {cwd, ignore, ' +
      'follow})`, which 14 keeps (gco-devkit#1172).',
    expiry:
      'retire when a fresh, gated, override-free scaffold with a mobile app resolves ' +
      '@expo/fingerprint with glob >= 14.0.2.',
    appliesTo: (components) => components.some((c) => c.type === 'mobile'),
  },
  ...['commander', '@commander-js/extra-typings'].map(
    (child): DependencyOverride => ({
      selector: `orval>${child}`,
      floor: '~15.0.0',
      reason: COMMANDER_PAIR_REASON,
      expiry: COMMANDER_PAIR_EXPIRY,
      appliesTo: anyComponent,
    }),
  ),
];

/**
 * The overrides a project with these components and databases carries: the
 * entries whose `appliesTo` holds for it.
 *
 * The undici floor (`anyComponentOrD1`): measured per shape on a gated, published scaffold (gco-devkit#593, cycle 1):
 * a frontend, a mobile app, a worker and a go service each resolve undici 7
 * below the floor on their own — frontend and mobile through their own orval
 * and openapi-toolkit, worker through the same plus vitest-pool-workers, go
 * through the root's openapi-toolkit — and the checker grades the floor NEEDED
 * in every one. Re-measured for gco-devkit#637 on 2026-10-26 by a gated
 * (7-day), lockfile-only resolution of the parents at their catalog ranges:
 * orval resolves undici 7.29.1, pool-workers 7.28.0, and wrangler — the one
 * undici parent a D1 database carries — 7.29.1, so a D1 database is held up as
 * well. A
 * root-only project resolves no undici, and the Postgres migrator's own
 * dependencies none either: there the floor would grade NOT USED, the weekly
 * `check-overrides.yml --apply` would strip it, and a later `add` would then
 * bring the vulnerable parents back with no floor. So the floor arrives with
 * the first component or D1 database instead. A Postgres database does not
 * count.
 *
 * The minimatch floors: measured on 2026-11-11 by a gated, lockfile-only
 * resolution of a fresh scaffold per shape (gco-devkit#1172). A frontend, a
 * worker, a go service, a D1 and a Postgres database each resolve eslint 10,
 * @eslint/config-array 0.23 and typescript-estree with minimatch 10, so those
 * three arrive with the first component or database (`anyComponentOrDatabase`).
 * A root-only project carries no ESLint. The @expo/fingerprint minimatch and
 * glob floors arrive with a mobile app only. The orval commander pair arrives
 * with the first component: frontend, mobile and worker declare orval, and a go
 * service brings it through the root's openapi-toolkit. No database does.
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
  catalogVersion(packageName: string): string;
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
  const [{ catalog, catalogs }, go] = await Promise.all([
    loadCatalogs(),
    loadGoSource(),
  ]);

  return {
    catalog,
    catalogs,
    peerAllowances: [...PEER_ALLOWANCES],
    overrides: [...DEPENDENCY_OVERRIDES],
    corepackVersion: COREPACK_VERSION,
    go,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
