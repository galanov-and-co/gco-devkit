import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEPENDENCY_SOURCES_DIR = resolveDependencySourcesDir();

function resolveDependencySourcesDir(): string {
  const candidates = [
    // Source/tests run from src/dependencies/sources.ts.
    path.resolve(__dirname, '../../dependency-sources'),
    // Keep a fallback for any future compiled layout.
    path.resolve(__dirname, '../dependency-sources'),
  ];

  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new Error(
      `Unable to locate dependency-sources directory. Checked: ${candidates.join(', ')}`,
    );
  }

  return found;
}

type DependencySection =
  | 'dependencies'
  | 'devDependencies'
  | 'peerDependencies'
  | 'optionalDependencies';

type NpmSourceName = 'root' | 'frontend' | 'worker' | 'd1' | 'e2e';

export interface GoRequire {
  module: string;
  version: string;
}

export interface TemplateDependencies {
  catalog: Record<string, string>;
  npm: Record<NpmSourceName, Partial<Record<DependencySection, Record<string, string>>>>;
  go: {
    version: string;
    requires: GoRequire[];
  };
  catalogVersion(packageName: string): string;
  npmVersion(source: NpmSourceName, section: DependencySection, packageName: string): string;
}

interface SourcePackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

interface SourceWorkspace {
  catalog?: Record<string, string>;
}

let cachedSources: Promise<TemplateDependencies> | undefined;

async function readJson(filePath: string): Promise<SourcePackageJson> {
  const content = await readFile(filePath, 'utf-8');
  return JSON.parse(content) as SourcePackageJson;
}

async function loadNpmSources(): Promise<TemplateDependencies['npm']> {
  const names: NpmSourceName[] = ['root', 'frontend', 'worker', 'd1', 'e2e'];
  const entries = await Promise.all(
    names.map(async (name) => {
      const pkgPath = path.join(DEPENDENCY_SOURCES_DIR, 'npm', name, 'package.json');
      const pkg = await readJson(pkgPath);
      return [
        name,
        {
          dependencies: pkg.dependencies ?? {},
          devDependencies: pkg.devDependencies ?? {},
          peerDependencies: pkg.peerDependencies ?? {},
          optionalDependencies: pkg.optionalDependencies ?? {},
        },
      ] as const;
    }),
  );

  return Object.fromEntries(entries) as TemplateDependencies['npm'];
}

async function loadCatalog(): Promise<Record<string, string>> {
  const workspacePath = path.join(DEPENDENCY_SOURCES_DIR, 'pnpm-workspace.yaml');
  const content = await readFile(workspacePath, 'utf-8');
  const parsed = yaml.parse(content) as SourceWorkspace;
  return parsed.catalog ?? {};
}

async function loadGoSource(): Promise<TemplateDependencies['go']> {
  const goModPath = path.join(DEPENDENCY_SOURCES_DIR, 'backend', 'go.mod');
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

function requireNpmVersion(
  npm: TemplateDependencies['npm'],
  source: NpmSourceName,
  section: DependencySection,
  packageName: string,
): string {
  const version = npm[source]?.[section]?.[packageName];
  if (!version) {
    throw new Error(`Missing npm dependency source for ${source}.${section}.${packageName}`);
  }
  return version;
}

async function loadDependencySources(): Promise<TemplateDependencies> {
  const [catalog, npm, go] = await Promise.all([
    loadCatalog(),
    loadNpmSources(),
    loadGoSource(),
  ]);

  return {
    catalog,
    npm,
    go,
    catalogVersion: (packageName) => requireCatalogVersion(catalog, packageName),
    npmVersion: (source, section, packageName) =>
      requireNpmVersion(npm, source, section, packageName),
  };
}

export function getDependencySources(): Promise<TemplateDependencies> {
  cachedSources ??= loadDependencySources();
  return cachedSources;
}
