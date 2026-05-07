import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CATEGORIES = ['rules', 'how-to', 'overview'] as const;
const LAYERS = ['core', 'product'] as const;

export type Category = (typeof CATEGORIES)[number];
export type Layer = (typeof LAYERS)[number];

export interface FileEntry {
  /** Relative path from docs root, e.g. "docs/core/rules/backend/code-quality.md" */
  resolvedPath: string;
  /** Description from YAML frontmatter, empty string if missing */
  description: string;
  /** Whether this file should be inlined in projectGuide() response */
  projectGuideInline: boolean;
}

export interface ScopeEntry {
  /** Scope name, e.g. "backend" */
  name: string;
  /** Description from _scope.md, empty string if missing */
  description: string;
  /** Files within this scope */
  files: FileEntry[];
}

export interface CategoryEntry {
  category: Category;
  rootFiles: FileEntry[];
  scopes: ScopeEntry[];
}

export interface Catalog {
  categories: CategoryEntry[];
}

export interface ResolvedPath {
  resolvedPath: string;
  absolutePath: string;
}

export interface PathResolution {
  resolved: ResolvedPath[];
  warnings: string[];
}

interface FrontmatterFields {
  description: string;
  projectGuideInline: boolean;
}

/**
 * Extract YAML frontmatter fields from a markdown file.
 * Returns description and project-guide-inline flag.
 */
export function extractFrontmatterFields(absolutePath: string): FrontmatterFields {
  try {
    const content = readFileSync(absolutePath, 'utf-8');
    const match = /^---\n([\s\S]*?)\n---/.exec(content);
    if (!match) return { description: '', projectGuideInline: false };
    const frontmatter = match[1] ?? '';
    const descMatch = /^description:\s*"?([^"\n]+)"?\s*$/m.exec(frontmatter);
    const inlineMatch = /^project-guide-inline:\s*(true|false)\s*$/m.exec(frontmatter);
    return {
      description: descMatch?.[1]?.trim() ?? '',
      projectGuideInline: inlineMatch?.[1] === 'true',
    };
  } catch {
    return { description: '', projectGuideInline: false };
  }
}

/**
 * Read the first line of a _scope.md file as the scope description.
 */
function readScopeDescription(absolutePath: string): string {
  try {
    const content = readFileSync(absolutePath, 'utf-8').trim();
    return content.split('\n')[0]?.trim() ?? '';
  } catch {
    return '';
  }
}

/**
 * Get the project root directory (contains docs/ directory).
 * Uses process.cwd() so the server finds docs/ in the project that invokes it,
 * not inside node_modules where this package is installed.
 *
 * During testing (VITEST_PROJECT_ROOT env var), uses the configured test root.
 */
export function getProjectRoot(): string {
  // Allow test environments to override the project root
  if (process.env['VITEST_PROJECT_ROOT']) {
    return process.env['VITEST_PROJECT_ROOT'];
  }
  return process.cwd();
}

/**
 * Scan a single layer+category directory and return its files and scopes.
 */
function scanLayerCategory(
  projectRoot: string,
  layer: Layer,
  category: Category,
): { rootFiles: FileEntry[]; scopes: ScopeEntry[] } {
  const dirPath = join(projectRoot, 'docs', layer, category);
  const rootFiles: FileEntry[] = [];
  const scopes: ScopeEntry[] = [];

  if (!existsSync(dirPath)) {
    return { rootFiles, scopes };
  }

  const entries = readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.md')) {
      const absolutePath = join(dirPath, entry.name);
      const resolvedPath = `docs/${layer}/${category}/${entry.name}`;
      const fields = extractFrontmatterFields(absolutePath);
      rootFiles.push({
        resolvedPath,
        description: fields.description,
        projectGuideInline: fields.projectGuideInline,
      });
    } else if (entry.isDirectory() && entry.name !== 'node_modules') {
      const scopeDir = join(dirPath, entry.name);
      const scopeDescription = existsSync(join(scopeDir, '_scope.md'))
        ? readScopeDescription(join(scopeDir, '_scope.md'))
        : '';

      const scopeFiles: FileEntry[] = [];
      const scopeEntries = readdirSync(scopeDir, { withFileTypes: true });

      for (const scopeEntry of scopeEntries) {
        if (
          scopeEntry.isFile() &&
          scopeEntry.name.endsWith('.md') &&
          scopeEntry.name !== '_scope.md'
        ) {
          const absolutePath = join(scopeDir, scopeEntry.name);
          const resolvedPath = `docs/${layer}/${category}/${entry.name}/${scopeEntry.name}`;
          const fields = extractFrontmatterFields(absolutePath);
          scopeFiles.push({
            resolvedPath,
            description: fields.description,
            projectGuideInline: fields.projectGuideInline,
          });
        }
      }

      scopes.push({
        name: entry.name,
        description: scopeDescription,
        files: scopeFiles,
      });
    }
  }

  return { rootFiles, scopes };
}

/**
 * Build a full catalog of all documents across all layers and categories.
 */
export function buildCatalog(projectRoot: string): Catalog {
  const categories: CategoryEntry[] = [];

  for (const category of CATEGORIES) {
    const allRootFiles: FileEntry[] = [];
    const allScopes: ScopeEntry[] = [];
    const scopeMap = new Map<string, ScopeEntry>();

    for (const layer of LAYERS) {
      const { rootFiles, scopes } = scanLayerCategory(projectRoot, layer, category);
      allRootFiles.push(...rootFiles);

      for (const scope of scopes) {
        const existing = scopeMap.get(scope.name);
        if (existing) {
          // Merge files from both layers; keep first non-empty description
          existing.files.push(...scope.files);
          if (!existing.description && scope.description) {
            existing.description = scope.description;
          }
        } else {
          scopeMap.set(scope.name, { ...scope });
        }
      }
    }

    // Sort scopes and their files for deterministic output
    for (const [, scope] of scopeMap) {
      allScopes.push(scope);
    }
    allScopes.sort((a, b) => a.name.localeCompare(b.name));

    categories.push({
      category,
      rootFiles: allRootFiles.sort((a, b) => a.resolvedPath.localeCompare(b.resolvedPath)),
      scopes: allScopes,
    });
  }

  return { categories };
}

/**
 * Resolve user-provided paths to absolute file paths.
 * Paths must use full docs root format:
 * - docs/{core|product}/{rules|how-to|overview}
 * - docs/{core|product}/{rules|how-to|overview}/<scope>
 * - docs/{core|product}/{rules|how-to|overview}/.../<file>.md
 */
export function resolvePaths(projectRoot: string, paths: string[]): PathResolution {
  const resolved: ResolvedPath[] = [];
  const warnings: string[] = [];

  for (const requestedPath of paths) {
    const pathResolved = resolveSinglePath(projectRoot, requestedPath);
    resolved.push(...pathResolved.resolved);
    warnings.push(...pathResolved.warnings);
  }

  return { resolved, warnings };
}

function resolveSinglePath(projectRoot: string, requestedPath: string): PathResolution {
  const resolved: ResolvedPath[] = [];
  const warnings: string[] = [];

  const fullPathMatch = /^docs\/(core|product)\/(rules|how-to|overview)(?:\/(.+))?$/.exec(
    requestedPath,
  );
  const shortPathMatch = /^(rules|how-to|overview)(?:\/|$)/.exec(requestedPath);

  if (!fullPathMatch) {
    if (shortPathMatch) {
      warnings.push(
        `Unknown path: '${requestedPath}'. Short category-prefixed paths are no longer supported. ${expectedPathFormatHint()}`,
      );
      return { resolved, warnings };
    }
    warnings.push(`Unknown path: '${requestedPath}'. ${expectedPathFormatHint()}`);
    return { resolved, warnings };
  }

  const layer = fullPathMatch[1] as Layer;
  const category = fullPathMatch[2] as Category;
  const rest = fullPathMatch[3];

  if (!rest) {
    // Entire category requested for a specific layer — return all files
    collectAllFiles(projectRoot, layer, category, resolved);
    if (resolved.length === 0) {
      warnings.push(`No documents found in '${requestedPath}'. ${expectedPathFormatHint()}`);
    }
    return { resolved, warnings };
  }

  const resolveOpts = { projectRoot, layer, category, resolved, warnings, requestedPath };

  if (rest.endsWith('.md')) {
    // File-level lookup
    resolveFileRequest({ ...resolveOpts, relativePath: rest });
  } else {
    // Scope-level lookup — return all files in the scope directory
    resolveScopeRequest({ ...resolveOpts, scopePath: rest });
  }

  return { resolved, warnings };
}

interface ResolveRequestOptions {
  projectRoot: string;
  layer: Layer;
  category: Category;
  resolved: ResolvedPath[];
  warnings: string[];
  requestedPath: string;
}

function resolveFileRequest(opts: ResolveRequestOptions & { relativePath: string }): void {
  const { projectRoot, layer, category, relativePath, resolved, warnings, requestedPath } = opts;
  let found = false;

  const absolutePath = join(projectRoot, 'docs', layer, category, relativePath);
  if (existsSync(absolutePath) && statSync(absolutePath).isFile()) {
    resolved.push({
      resolvedPath: `docs/${layer}/${category}/${relativePath}`,
      absolutePath,
    });
    found = true;
  }

  if (!found) {
    const alternatives = findAlternatives(projectRoot, layer, category, relativePath);
    warnings.push(
      `Unknown path: '${requestedPath}'.${alternatives ? ` ${alternatives}` : ''} ${expectedPathFormatHint()}`,
    );
  }
}

function resolveScopeRequest(opts: ResolveRequestOptions & { scopePath: string }): void {
  const { projectRoot, layer, category, scopePath, resolved, warnings, requestedPath } = opts;
  let found = false;

  const dirPath = join(projectRoot, 'docs', layer, category, scopePath);
  if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
    collectFilesInDir(dirPath, `docs/${layer}/${category}/${scopePath}`, resolved);
    found = true;
  }

  if (!found) {
    const alternatives = findScopeAlternatives(projectRoot, layer, category);
    warnings.push(
      `Unknown path: '${requestedPath}'.${alternatives ? ` Available scopes under docs/${layer}/${category}/: ${alternatives}` : ''} ${expectedPathFormatHint()}`,
    );
  }
}

function collectAllFiles(
  projectRoot: string,
  layer: Layer,
  category: Category,
  resolved: ResolvedPath[],
): void {
  const dirPath = join(projectRoot, 'docs', layer, category);
  if (!existsSync(dirPath)) return;
  collectFilesInDir(dirPath, `docs/${layer}/${category}`, resolved);
}

function collectFilesInDir(
  dirPath: string,
  resolvedPrefix: string,
  resolved: ResolvedPath[],
): void {
  if (!existsSync(dirPath)) return;
  const entries = readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== '_scope.md') {
      resolved.push({
        resolvedPath: `${resolvedPrefix}/${entry.name}`,
        absolutePath: join(dirPath, entry.name),
      });
    } else if (entry.isDirectory() && entry.name !== 'node_modules') {
      collectFilesInDir(join(dirPath, entry.name), `${resolvedPrefix}/${entry.name}`, resolved);
    }
  }
}

function findAlternatives(
  projectRoot: string,
  layer: Layer,
  category: Category,
  relativePath: string,
): string {
  // Try to find files in the same scope directory
  const parts = relativePath.split('/');
  if (parts.length > 1) {
    const scopePath = parts.slice(0, -1).join('/');
    const files: string[] = [];
    const dirPath = join(projectRoot, 'docs', layer, category, scopePath);
    if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
      const entries = readdirSync(dirPath);
      files.push(...entries.filter((e) => e.endsWith('.md') && e !== '_scope.md'));
    }
    if (files.length > 0) {
      return `Available files in docs/${layer}/${category}/${scopePath}/: [${[...new Set(files)].sort().join(', ')}]`;
    }
  }

  // Fall back to listing scopes
  const scopeAlternatives = findScopeAlternatives(projectRoot, layer, category);
  return scopeAlternatives
    ? `Available scopes under docs/${layer}/${category}/: ${scopeAlternatives}`
    : '';
}

function findScopeAlternatives(projectRoot: string, layer: Layer, category: Category): string {
  const scopes = new Set<string>();
  const dirPath = join(projectRoot, 'docs', layer, category);
  if (existsSync(dirPath)) {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        scopes.add(entry.name);
      }
    }
  }

  if (scopes.size === 0) return '';
  return `[${[...scopes].sort().join(', ')}]`;
}

function expectedPathFormatHint(): string {
  return 'Expected full path format: docs/{core|product}/{rules|how-to|overview}/... (for example: docs/core/rules/ai/workflow.md).';
}
