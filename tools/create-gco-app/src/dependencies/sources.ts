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
    corepackVersion: COREPACK_VERSION,
    go,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
