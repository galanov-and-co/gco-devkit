import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docsRoot as gcoDocsRoot } from '@galanov-and-co/gco-docs';

export const BASE_CATEGORIES = ['rules', 'how-to', 'overview'] as const;
export type BaseCategory = (typeof BASE_CATEGORIES)[number];
export type Category = BaseCategory | 'planning';
export type Source = 'core' | 'project';

export interface FileEntry {
  /** Path relative to the source root, e.g. "rules/frontend/styling.md". No source prefix. */
  resolvedPath: string;
  /** Description from YAML frontmatter, empty string if missing */
  description: string;
  /** Whether this file should be inlined in projectGuide() response */
  projectGuideInline: boolean;
}

export interface ScopeEntry {
  name: string;
  /** Description from _scope.md (frontmatter description, falling back to body's first line) */
  description: string;
  files: FileEntry[];
}

export interface CategoryEntry {
  category: Category;
  rootFiles: FileEntry[];
  scopes: ScopeEntry[];
}

export interface SourceCatalog {
  source: Source;
  categories: CategoryEntry[];
}

export interface Catalog {
  core: SourceCatalog;
  project: SourceCatalog;
}

export interface ResolvedFile {
  /** Path relative to the source root. */
  resolvedPath: string;
  absolutePath: string;
  source: Source;
}

export interface ResolveResult {
  resolved: ResolvedFile[];
  warnings: string[];
}

interface FrontmatterFields {
  description: string;
  projectGuideInline: boolean;
}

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

function readScopeDescription(absolutePath: string): string {
  try {
    const fields = extractFrontmatterFields(absolutePath);
    if (fields.description) return fields.description;
    const content = readFileSync(absolutePath, 'utf-8');
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
    return body.split('\n')[0]?.trim() ?? '';
  } catch {
    return '';
  }
}

/**
 * The universal core docs root, resolved from the @galanov-and-co/gco-docs dependency.
 */
export function getCoreRoot(): string {
  return gcoDocsRoot;
}

/**
 * The project's local docs root: `<cwd>/docs`. Test environments override via VITEST_PROJECT_DOCS env var.
 */
export function getProjectDocsRoot(): string {
  if (process.env['VITEST_PROJECT_DOCS']) {
    return process.env['VITEST_PROJECT_DOCS'];
  }
  return join(process.cwd(), 'docs');
}

/**
 * The project root (containing the docs/ directory and README.md).
 */
export function getProjectRoot(): string {
  if (process.env['VITEST_PROJECT_ROOT']) {
    return process.env['VITEST_PROJECT_ROOT'];
  }
  return process.cwd();
}

/**
 * Scan a single category directory under a given source root.
 */
function scanCategory(
  sourceRoot: string,
  category: Category,
): { rootFiles: FileEntry[]; scopes: ScopeEntry[] } {
  const dirPath = join(sourceRoot, category);
  const rootFiles: FileEntry[] = [];
  const scopes: ScopeEntry[] = [];

  if (!existsSync(dirPath)) {
    return { rootFiles, scopes };
  }

  const entries = readdirSync(dirPath, { withFileTypes: true });

  for (const entry of entries) {
    if (
      entry.isFile() &&
      entry.name.endsWith('.md') &&
      entry.name !== '_scope.md' &&
      !entry.name.startsWith('.')
    ) {
      const absolutePath = join(dirPath, entry.name);
      const fields = extractFrontmatterFields(absolutePath);
      rootFiles.push({
        resolvedPath: `${category}/${entry.name}`,
        description: fields.description,
        projectGuideInline: fields.projectGuideInline,
      });
    } else if (
      entry.isDirectory() &&
      entry.name !== 'node_modules' &&
      !entry.name.startsWith('.')
    ) {
      const scopeDir = join(dirPath, entry.name);
      const scopeMdPath = join(scopeDir, '_scope.md');
      const scopeDescription = existsSync(scopeMdPath) ? readScopeDescription(scopeMdPath) : '';

      const scopeFiles: FileEntry[] = [];
      for (const scopeEntry of readdirSync(scopeDir, { withFileTypes: true })) {
        if (
          scopeEntry.isFile() &&
          scopeEntry.name.endsWith('.md') &&
          scopeEntry.name !== '_scope.md' &&
          !scopeEntry.name.startsWith('.')
        ) {
          const absolutePath = join(scopeDir, scopeEntry.name);
          const fields = extractFrontmatterFields(absolutePath);
          scopeFiles.push({
            resolvedPath: `${category}/${entry.name}/${scopeEntry.name}`,
            description: fields.description,
            projectGuideInline: fields.projectGuideInline,
          });
        }
      }

      scopes.push({
        name: entry.name,
        description: scopeDescription,
        files: scopeFiles.sort((a, b) => a.resolvedPath.localeCompare(b.resolvedPath)),
      });
    }
  }

  return {
    rootFiles: rootFiles.sort((a, b) => a.resolvedPath.localeCompare(b.resolvedPath)),
    scopes: scopes.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function buildSourceCatalog(source: Source, sourceRoot: string, categories: Category[]): SourceCatalog {
  const out: CategoryEntry[] = [];
  for (const category of categories) {
    const { rootFiles, scopes } = scanCategory(sourceRoot, category);
    out.push({ category, rootFiles, scopes });
  }
  return { source, categories: out };
}

export function buildCatalog(coreRoot: string, projectRoot: string): Catalog {
  return {
    core: buildSourceCatalog('core', coreRoot, [...BASE_CATEGORIES]),
    project: buildSourceCatalog('project', projectRoot, [...BASE_CATEGORIES, 'planning']),
  };
}

/**
 * Resolve a list of requested paths against both sources. A path that exists in both is returned twice
 * (once per source) so callers can render both versions.
 */
export function resolvePaths(coreRoot: string, projectRoot: string, paths: string[]): ResolveResult {
  const resolved: ResolvedFile[] = [];
  const warnings: string[] = [];

  for (const requestedPath of paths) {
    const single = resolveSinglePath(coreRoot, projectRoot, requestedPath);
    resolved.push(...single.resolved);
    warnings.push(...single.warnings);
  }

  return { resolved, warnings };
}

function resolveSinglePath(coreRoot: string, projectRoot: string, requestedPath: string): ResolveResult {
  const resolved: ResolvedFile[] = [];
  const warnings: string[] = [];

  const trimmed = requestedPath.replace(/^\/+/, '').replace(/\/+$/, '');

  if (/^docs\/(core|product)\//.test(trimmed)) {
    warnings.push(
      `Unknown path: '${requestedPath}'. Legacy docs/{core|product}/... prefixes are no longer supported. ${expectedPathFormatHint()}`,
    );
    return { resolved, warnings };
  }

  const segments = trimmed.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) {
    warnings.push(`Unknown path: '${requestedPath}'. ${expectedPathFormatHint()}`);
    return { resolved, warnings };
  }

  const head = segments[0] as Category | string;
  const isAllowedCategory =
    head === 'rules' || head === 'how-to' || head === 'overview' || head === 'planning';
  if (!isAllowedCategory) {
    warnings.push(`Unknown path: '${requestedPath}'. ${expectedPathFormatHint()}`);
    return { resolved, warnings };
  }

  const category = head as Category;
  const rest = segments.slice(1).join('/');

  const sourcesToTry: { source: Source; root: string }[] =
    category === 'planning'
      ? [{ source: 'project', root: projectRoot }]
      : [
          { source: 'core', root: coreRoot },
          { source: 'project', root: projectRoot },
        ];

  if (segments.length === 1) {
    // Entire category — collect files from each source independently.
    let anyFound = false;
    for (const { source, root } of sourcesToTry) {
      const before = resolved.length;
      collectAllFilesUnderCategory(root, source, category, resolved);
      if (resolved.length > before) anyFound = true;
    }
    if (!anyFound) {
      warnings.push(`No documents found in '${requestedPath}'. ${expectedPathFormatHint()}`);
    }
    return { resolved, warnings };
  }

  if (rest.endsWith('.md')) {
    let anyFound = false;
    for (const { source, root } of sourcesToTry) {
      const absolutePath = join(root, category, rest);
      if (existsSync(absolutePath) && statSync(absolutePath).isFile()) {
        resolved.push({ resolvedPath: `${category}/${rest}`, absolutePath, source });
        anyFound = true;
      }
    }
    if (!anyFound) {
      const alt = describeAlternatives(sourcesToTry, category, rest);
      warnings.push(
        `Unknown path: '${requestedPath}'.${alt ? ` ${alt}` : ''} ${expectedPathFormatHint()}`,
      );
    }
    return { resolved, warnings };
  }

  // Scope-level (or planning-initiative-level) lookup
  let anyFound = false;
  for (const { source, root } of sourcesToTry) {
    const dirPath = join(root, category, rest);
    if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
      collectFilesInDir(dirPath, `${category}/${rest}`, source, resolved);
      anyFound = true;
    }
  }
  if (!anyFound) {
    const scopeAlt = describeScopeAlternatives(sourcesToTry, category);
    warnings.push(
      `Unknown path: '${requestedPath}'.${scopeAlt ? ` Available scopes under ${category}/: ${scopeAlt}` : ''} ${expectedPathFormatHint()}`,
    );
  }
  return { resolved, warnings };
}

function collectAllFilesUnderCategory(
  sourceRoot: string,
  source: Source,
  category: Category,
  out: ResolvedFile[],
): void {
  const dirPath = join(sourceRoot, category);
  if (!existsSync(dirPath)) return;
  collectFilesInDir(dirPath, category, source, out);
}

function collectFilesInDir(
  dirPath: string,
  resolvedPrefix: string,
  source: Source,
  out: ResolvedFile[],
): void {
  if (!existsSync(dirPath)) return;
  const entries = readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.isFile() &&
      entry.name.endsWith('.md') &&
      entry.name !== '_scope.md' &&
      !entry.name.startsWith('.')
    ) {
      out.push({
        resolvedPath: `${resolvedPrefix}/${entry.name}`,
        absolutePath: join(dirPath, entry.name),
        source,
      });
    } else if (
      entry.isDirectory() &&
      entry.name !== 'node_modules' &&
      !entry.name.startsWith('.')
    ) {
      collectFilesInDir(
        join(dirPath, entry.name),
        `${resolvedPrefix}/${entry.name}`,
        source,
        out,
      );
    }
  }
}

function describeAlternatives(
  sourcesToTry: { source: Source; root: string }[],
  category: Category,
  relativePath: string,
): string {
  const parts = relativePath.split('/');
  if (parts.length > 1) {
    const scopePath = parts.slice(0, -1).join('/');
    const files = new Set<string>();
    for (const { root } of sourcesToTry) {
      const dirPath = join(root, category, scopePath);
      if (existsSync(dirPath) && statSync(dirPath).isDirectory()) {
        for (const entry of readdirSync(dirPath)) {
          if (entry.endsWith('.md') && entry !== '_scope.md') files.add(entry);
        }
      }
    }
    if (files.size > 0) {
      return `Available files in ${category}/${scopePath}/: [${[...files].sort().join(', ')}]`;
    }
  }
  const scopes = describeScopeAlternatives(sourcesToTry, category);
  return scopes ? `Available scopes under ${category}/: ${scopes}` : '';
}

function describeScopeAlternatives(
  sourcesToTry: { source: Source; root: string }[],
  category: Category,
): string {
  const scopes = new Set<string>();
  for (const { root } of sourcesToTry) {
    const dirPath = join(root, category);
    if (!existsSync(dirPath)) continue;
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        entry.name !== 'node_modules' &&
        !entry.name.startsWith('.')
      ) {
        scopes.add(entry.name);
      }
    }
  }
  if (scopes.size === 0) return '';
  return `[${[...scopes].sort().join(', ')}]`;
}

export function expectedPathFormatHint(): string {
  return 'Expected paths like: rules/{file}.md, rules/{scope}/{file}.md, how-to/{file}.md, overview/{scope}/{file}.md, or planning/{initiative}/... (project only).';
}
