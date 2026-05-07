/**
 * Scans domain module source files at vitest config time (Node.js context)
 * and extracts architectural metadata per domain directory.
 *
 * Results are injected into the worker runtime via Vite's `define` config
 * so that architectural fitness tests can validate structural rules
 * without needing filesystem access at runtime.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

/** A single domain file's schema import data. */
export interface ArchImportEntry {
  domain: string;
  file: string;
  imports: string[];
}

/** A cross-module import entry (for cycle detection and deep-import checks). */
export interface ModuleImportEntry {
  sourceModule: string;
  sourceFile: string;
  targetModule: string;
  isDeepImport: boolean;
}

/** A SQL string entry (for cross-domain SQL checks). */
export interface SqlStringEntry {
  module: string;
  file: string;
  domainPrefixes: string[];
}

/** Directories that are infrastructure, not domain modules. */
const INFRASTRUCTURE_DIRS = new Set(['generated', 'middleware']);

const SCHEMA_IMPORT_PATTERN = /@d1\/main\/schema\S*/g;

const SRC_DIR = resolve(import.meta.dirname, '../../src');

/**
 * Recursively list all `.ts` source files (excluding tests and declarations)
 * within a directory. Returns paths relative to `baseDir`.
 */
function listSourceFiles(dir: string, baseDir: string = dir): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = resolve(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      results.push(...listSourceFiles(fullPath, baseDir));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.test.ts') && !entry.endsWith('.d.ts')) {
      // Return path relative to baseDir (e.g., 'orders/repository.ts')
      results.push(fullPath.slice(baseDir.length + 1));
    }
  }
  return results;
}

/**
 * Strip single-line (`// ...`) and multi-line (`/* ... *​/`) comments from
 * TypeScript source content so that regex-based scanners do not produce
 * false positives from import-like text inside comments.
 */
function stripComments(content: string): string {
  return content.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * Discover domain directories by filtering `src/` subdirectories
 * to exclude infrastructure directories and non-directory entries.
 */
function discoverDomainDirs(): string[] {
  return readdirSync(SRC_DIR).filter((entry) => {
    if (INFRASTRUCTURE_DIRS.has(entry)) return false;
    const fullPath = resolve(SRC_DIR, entry);
    return statSync(fullPath).isDirectory();
  });
}

/**
 * Extract `@d1/main/schema` import paths from a TypeScript source file.
 * Only looks at import declarations, not comments or strings.
 */
function extractSchemaImports(filePath: string): string[] {
  const content = stripComments(readFileSync(filePath, 'utf-8'));
  const imports: string[] = [];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    // Only match actual import statements
    if (!trimmed.startsWith('import ')) continue;
    if (!trimmed.includes('@d1/main/schema')) continue;

    const matches = trimmed.match(SCHEMA_IMPORT_PATTERN);
    if (matches) {
      for (const match of matches) {
        // Strip trailing quote characters and semicolons
        imports.push(match.replace(/['";\s]+$/g, ''));
      }
    }
  }

  return imports;
}

/**
 * Scan all domain directories and collect schema import metadata.
 *
 * Returns entries only for files that actually import from `@d1/main/schema`.
 */
export function scanArchitecturalImports(): ArchImportEntry[] {
  const domains = discoverDomainDirs();
  const entries: ArchImportEntry[] = [];

  for (const domain of domains) {
    const domainDir = resolve(SRC_DIR, domain);
    const files = listSourceFiles(domainDir);

    for (const file of files) {
      const filePath = resolve(domainDir, file);
      const imports = extractSchemaImports(filePath);

      if (imports.length > 0) {
        entries.push({ domain, file, imports });
      }
    }
  }

  return entries;
}

/**
 * Pattern matching `@/{module}` imports in import statements.
 * Captures: group 1 = module name, group 2 = optional sub-path (deep import).
 *
 * Examples:
 *   `import { foo } from '@/orders';`        -> module='orders', sub=undefined
 *   `import { bar } from '@/orders/utils';`  -> module='orders', sub='/utils'
 */
const MODULE_IMPORT_PATTERN = /from\s+['"]@\/(\w+)(\/\S+)?['"]/g;

/**
 * Scan all domain module source files for `@/{module}` imports.
 *
 * Returns entries for every cross-module or deep import found.
 * Skips `@/env` (shared infrastructure, not a module-to-module import).
 */
export function scanModuleImports(): ModuleImportEntry[] {
  const domains = discoverDomainDirs();
  const domainSet = new Set(domains);
  const entries: ModuleImportEntry[] = [];

  for (const domain of domains) {
    const domainDir = resolve(SRC_DIR, domain);
    const files = listSourceFiles(domainDir);

    for (const file of files) {
      const filePath = resolve(domainDir, file);
      const content = stripComments(readFileSync(filePath, 'utf-8'));

      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('import ')) continue;
        if (!trimmed.includes('@/')) continue;

        // Reset regex state for each line
        MODULE_IMPORT_PATTERN.lastIndex = 0;
        let match;
        while ((match = MODULE_IMPORT_PATTERN.exec(trimmed)) !== null) {
          const targetModule = match[1] ?? '';
          const subPath = match[2];

          // Skip shared infrastructure imports (e.g., @/env)
          if (!domainSet.has(targetModule)) continue;

          entries.push({
            sourceModule: domain,
            sourceFile: file,
            targetModule,
            isDeepImport: subPath !== undefined,
          });
        }
      }
    }
  }

  return entries;
}

/**
 * Scan domain module source files for SQL string literals containing `domain__` prefixes.
 *
 * Only detects prefixes for known domain directories (e.g., `orders__`, `users__`).
 * Returns entries only for files that actually contain domain prefixes.
 */
export function scanSqlStrings(): SqlStringEntry[] {
  const domains = discoverDomainDirs();
  const domainSet = new Set(domains);
  const entries: SqlStringEntry[] = [];

  if (domains.length === 0) {
    return entries;
  }

  // Build a regex that only matches known domain prefixes followed by `__`
  // e.g., /\b(orders|users)__/g
  const domainPrefixPattern = new RegExp(`\\b(${domains.join('|')})__`, 'g');

  for (const domain of domains) {
    const domainDir = resolve(SRC_DIR, domain);
    const files = listSourceFiles(domainDir);

    for (const file of files) {
      const filePath = resolve(domainDir, file);
      const content = stripComments(readFileSync(filePath, 'utf-8'));

      // Collect unique domain prefixes from string literals
      const prefixes = new Set<string>();

      domainPrefixPattern.lastIndex = 0;
      let match;
      while ((match = domainPrefixPattern.exec(content)) !== null) {
        const domainName = match[1] ?? '';
        if (domainSet.has(domainName)) {
          prefixes.add(`${domainName}__`);
        }
      }

      if (prefixes.size > 0) {
        entries.push({
          module: domain,
          file,
          domainPrefixes: [...prefixes].sort(),
        });
      }
    }
  }

  return entries;
}
