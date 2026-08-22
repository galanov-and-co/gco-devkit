import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'yaml';
import { deriveExpoCoupledExemptions } from './expo-coupled.js';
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
 * is the point — but four peer conflicts already exist in the default catalog
 * before any component is chosen, and a fifth arrives with the mobile component.
 * Without a waiver each is a scaffold that cannot install at all, so these are
 * emitted rather than discovered by whoever runs `pnpm install` first.
 *
 * EVERY ENTRY IS A SUPPRESSION AND OWES A RETIREMENT CONDITION
 * (`portfolio/rules/devops/security-scanning.md` §6), so each carries the
 * external fact whose change makes it unnecessary. None of them is Expo-related
 * — that is the measured result, not an aspiration: the Expo family, fully
 * gated under the split catalogs, is peer-clean in both trees.
 *
 * THE `expiry` FIELD IS CHECKED BY A HUMAN, NOT BY A GATE, and saying otherwise
 * was this docblock's own error. `pnpm deps:overrides:check` does not read these
 * at all: `check-stale-overrides` reads the ROOT `package.json`'s
 * `pnpm.overrides` and only the `>=x.y.z` specifiers there, and it opens neither
 * `pnpm-workspace.yaml` nor any `peerDependencyRules` block. So an allowance
 * whose upstream constraint has been fixed will sit here indefinitely with
 * nothing to notice. Widening that checker to cover the workspace file and
 * `allowedVersions` is
 * {@link https://github.com/galanov-and-co/gco-devkit/issues/191 gco-devkit#191};
 * until it lands, these entries are re-read by hand whenever the packages they
 * name publish.
 *
 * `mobileOnly` RECORDS which allowance the mobile component adds; it does NOT
 * gate emission, and it cannot. `pnpm-workspace.yaml` is rendered by
 * `writeInitialConfigs` with `components: []` — deliberately, so the `add` path
 * amends one file rather than re-rendering it — so no component signal exists at
 * that point and none arrives later, because `updateWorkspace` edits the YAML
 * document instead of re-running this template. The file's `allowBuilds` block
 * already resolves the same problem the same way, listing the React Native
 * native builds unconditionally and saying they are harmless without a mobile
 * app. So all five allowances ship into every project, mobile or not: emitting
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
 * The waivers, in emission order. Measured on a scrubbed resolution with the
 * maturity gate armed; see each entry's `reason`.
 */
export const PEER_ALLOWANCES: readonly PeerAllowance[] = [
  {
    selector: 'eslint-plugin-import>eslint',
    allowed: '10',
    mobileOnly: false,
    reason:
      'the default catalog sits on ESLint 10 ahead of its plugin ecosystem; ' +
      'eslint-plugin-import@2.32.0 is the newest published and still peers ESLint 9.',
    expiry: 'retire when eslint-plugin-import publishes a release peering eslint 10.',
  },
  {
    selector: 'eslint-plugin-jsx-a11y>eslint',
    allowed: '10',
    mobileOnly: false,
    reason: 'same ESLint 10 lead; eslint-plugin-jsx-a11y@6.10.2 is the newest published.',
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
];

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
   * The Expo-coupled exemptions emitted into the generated app's
   * `minimumReleaseAgeExclude` (alongside the first-party `@galanov-and-co/*`
   * template literal): the fixed Expo publisher-namespace globs (`@expo/*`,
   * `expo`, `expo-*`, which cover `expo` and its transitive closure) plus EXACT
   * catalog:mobile names for the Expo-coupled packages outside those namespaces
   * (the React-Native family, `@sentry/react-native`, `*-expo` tooling). Derived
   * from the catalogs so an SDK bump regenerates it with no manual edits — see
   * `deriveExpoCoupledExemptions`. The community-open `react-native-*` prefix is
   * never globbed, and keys shared with the default `catalog:` (`react` /
   * `react-dom`) are omitted, so the whole default catalog and any community /
   * app-added package keep the maturity buffer.
   *
   * RENDER-ORPHANED, DELIBERATELY, AND AWAITING DELETION. Nothing consumes this
   * any more: `templates/root/pnpm-workspace.yaml.eta` no longer emits it, so a
   * scaffolded app's `minimumReleaseAgeExclude` carries the first-party scope
   * alone and the whole Expo family is gated like everything else. The field,
   * `expo-coupled.ts` and `expo-coupled.test.ts` are retired together by step
   * 2.1 of the Expo-maturity-gate plan's batch 3; they are left in place here
   * only so that removal stays one reviewable change. Do not build anything new
   * on it.
   */
  expoCoupledExemptions: string[];
  /**
   * `peerDependencyRules.allowedVersions` entries emitted into the generated
   * workspace beside `strictPeerDependencies: true`. See {@link PEER_ALLOWANCES}
   * for why each one exists and what retires it.
   */
  peerAllowances: PeerAllowance[];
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
    // Minimal retarget for the catalog split: the derivation classifies over the
    // mobile importer's named-catalog keys, which now live in two catalogs
    // rather than one. Merging them reproduces the pre-split input set exactly.
    // Not worth improving — batch 3 deletes the whole derivation.
    expoCoupledExemptions: deriveExpoCoupledExemptions(
      { ...catalogs['expo'], ...catalogs['mobile'] },
      catalog,
    ),
    peerAllowances: [...PEER_ALLOWANCES],
    corepackVersion: COREPACK_VERSION,
    go,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
