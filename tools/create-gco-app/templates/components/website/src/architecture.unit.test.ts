/**
 * Rules between the domain modules that ESLint's `local/module-boundary` doesn't check:
 * - no circular dependencies between modules;
 * - `src/shared/` does not import from `src/modules/`.
 *
 * Both hold while the website has no module yet.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

// ---------------------------------------------------------------------------
// Filesystem scanner
// ---------------------------------------------------------------------------

const SRC_DIR = path.resolve(import.meta.dirname, '.');
const MODULES_DIR = path.join(SRC_DIR, 'modules');
const SHARED_DIR = path.join(SRC_DIR, 'shared');

/** Match static `import` and `from` declarations that reference @/modules/. */
const MODULE_IMPORT_RE = /(?:import|from)\s+['"](@\/modules\/[^'"]+)['"]/g;

interface SourceFile {
  /** Absolute path to the file. */
  absolutePath: string;
  /** Path relative to src/ (e.g., "modules/orders/components/OrderList.astro"). */
  relativePath: string;
  /** File content. */
  content: string;
}

/**
 * Recursively discovers .astro, .svelte and .ts source files under `dir`,
 * excluding unit test files (*.unit.test.*).
 * Returns empty array if `dir` does not exist.
 */
function scanSourceFiles(dir: string): SourceFile[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const results: SourceFile[] = [];

  function walk(currentDir: string): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (
        entry.isFile() &&
        /\.(astro|svelte|ts)$/.test(entry.name) &&
        !entry.name.includes('.unit.test.')
      ) {
        results.push({
          absolutePath: fullPath,
          relativePath: path.relative(SRC_DIR, fullPath),
          content: fs.readFileSync(fullPath, 'utf-8'),
        });
      }
    }
  }

  walk(dir);
  return results;
}

/**
 * Extracts the module name from a file path relative to src/.
 * Returns undefined if the file is not inside modules/.
 *
 * Example: "modules/orders/components/OrderList.svelte" -> "orders"
 */
function extractModuleName(relativePath: string): string | undefined {
  const match = /^modules\/([^/]+)\//.exec(relativePath);
  return match?.[1];
}

/**
 * Extracts the target module name from an @/modules/ import path.
 * Returns the module name (first path segment after "modules/").
 *
 * Example: "@/modules/orders" -> "orders"
 * Example: "@/modules/orders/components/OrderList" -> "orders"
 */
function extractTargetModule(importPath: string): string {
  // importPath is like "@/modules/orders" or "@/modules/orders/components/OrderList"
  const afterModules = importPath.slice('@/modules/'.length);
  const slashIndex = afterModules.indexOf('/');
  return slashIndex === -1 ? afterModules : afterModules.slice(0, slashIndex);
}

/**
 * Strips single-line (`// ...`) and multi-line (`/* ... *​/`) comments from source text.
 * Simple approach operating line-by-line — not a full parser, but sufficient
 * for preventing false positives from commented-out import statements. Import
 * statements in `.svelte` files live in the `<script lang="ts">` block, so the
 * same JS/TS comment forms apply.
 */
function stripComments(content: string): string {
  let result = '';
  let inBlockComment = false;

  for (const line of content.split('\n')) {
    let processed = '';
    let i = 0;

    while (i < line.length) {
      if (inBlockComment) {
        const endIdx = line.indexOf('*/', i);
        if (endIdx === -1) {
          // Entire rest of line is inside block comment
          break;
        }
        // Skip past the closing */
        i = endIdx + 2;
        inBlockComment = false;
        continue;
      }

      // Check for single-line comment
      if (line[i] === '/' && line[i + 1] === '/') {
        // Rest of line is a comment
        break;
      }

      // Check for block comment start
      if (line[i] === '/' && line[i + 1] === '*') {
        inBlockComment = true;
        i += 2;
        continue;
      }

      processed += line[i];
      i++;
    }

    result += processed + '\n';
  }

  return result;
}

/**
 * Extracts all @/modules/* import paths from file content.
 * Strips comments first to avoid matching import-like text in comments.
 */
function extractModuleImports(content: string): string[] {
  const stripped = stripComments(content);
  const imports: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(MODULE_IMPORT_RE.source, MODULE_IMPORT_RE.flags);
  while ((match = re.exec(stripped)) !== null) {
    if (match[1] !== undefined) {
      imports.push(match[1]);
    }
  }
  return imports;
}

// ---------------------------------------------------------------------------
// Test data: scan once, share across test suites
// ---------------------------------------------------------------------------

const moduleFiles = scanSourceFiles(MODULES_DIR);
const sharedFiles = scanSourceFiles(SHARED_DIR);

// ---------------------------------------------------------------------------
// 1. Dependency direction — no cycles between domain modules
// ---------------------------------------------------------------------------

describe('architectural fitness: dependency direction (no cycles)', () => {
  it('should have no circular dependencies between domain modules', () => {
    if (moduleFiles.length === 0) {
      // No modules yet — skip cycle detection
      return;
    }

    // Build a directed graph: sourceModule -> Set<targetModule>
    const graph = new Map<string, Set<string>>();

    for (const file of moduleFiles) {
      const sourceModule = extractModuleName(file.relativePath);
      if (!sourceModule) continue;

      const imports = extractModuleImports(file.content);
      for (const importPath of imports) {
        const targetModule = extractTargetModule(importPath);
        if (targetModule === sourceModule) continue; // intra-module, skip

        if (!graph.has(sourceModule)) {
          graph.set(sourceModule, new Set());
        }
        graph.get(sourceModule)!.add(targetModule);
      }
    }

    // DFS cycle detection
    const visited = new Set<string>();
    const inStack = new Set<string>();
    const cyclePath: string[] = [];

    function hasCycle(node: string): boolean {
      visited.add(node);
      inStack.add(node);
      cyclePath.push(node);

      const neighbors = graph.get(node) ?? new Set();
      for (const neighbor of neighbors) {
        if (inStack.has(neighbor)) {
          cyclePath.push(neighbor);
          return true;
        }
        if (!visited.has(neighbor) && hasCycle(neighbor)) {
          return true;
        }
      }

      inStack.delete(node);
      cyclePath.pop();
      return false;
    }

    for (const node of graph.keys()) {
      if (!visited.has(node)) {
        if (hasCycle(node)) {
          const cycleStart = cyclePath[cyclePath.length - 1] ?? '';
          const cycleStartIndex = cyclePath.indexOf(cycleStart);
          const cycle = cyclePath.slice(cycleStartIndex);
          expect.fail(
            `Circular dependency detected: ${cycle.join(' → ')}. ` +
              'Domain modules must form a directed acyclic graph.',
          );
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Shared infrastructure isolation — shared/ must not import from modules/
// ---------------------------------------------------------------------------

describe('architectural fitness: shared infrastructure isolation', () => {
  it('should not import from @/modules/ in shared files', () => {
    if (sharedFiles.length === 0) {
      // No shared files yet — skip isolation checks
      return;
    }

    const violations: string[] = [];

    for (const file of sharedFiles) {
      const cleanContent = stripComments(file.content);
      const re = new RegExp(MODULE_IMPORT_RE.source, MODULE_IMPORT_RE.flags);
      let match: RegExpExecArray | null;
      while ((match = re.exec(cleanContent)) !== null) {
        if (match[1] !== undefined) {
          violations.push(`  ${file.relativePath} imports ${match[1]}`);
        }
      }
    }

    if (violations.length > 0) {
      expect.fail(
        `Shared infrastructure files must not depend on domain modules:\n${violations.join('\n')}\n` +
          'Files in src/shared/ must not import from @/modules/.',
      );
    }
  });
});
