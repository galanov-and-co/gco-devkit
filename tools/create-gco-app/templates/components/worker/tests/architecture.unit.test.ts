/**
 * Architectural fitness tests.
 *
 * Validates structural rules across domain modules:
 * - Schema ownership: modules import only their own `@d1/main/schema` sub-path
 * - Dependency direction: no circular dependencies between domain modules
 * - No deep imports: cross-module imports use barrel exports only
 * - Cross-domain SQL: modules reference only their own `domain__` prefixed tables
 *
 * All metadata is scanned at vitest config time (Node.js context) via
 * `tests/helpers/architecture.ts` and injected through Vite `define`.
 *
 * Tests are designed to pass with zero domain modules (template baseline) and
 * activate enforcement automatically as modules are added.
 */
import { describe, expect, it } from 'vitest';

import type { ArchImportEntry, ModuleImportEntry, SqlStringEntry } from './helpers/architecture';

declare const __ARCH_IMPORTS__: ArchImportEntry[];
declare const __MODULE_IMPORTS__: ModuleImportEntry[];
declare const __SQL_STRINGS__: SqlStringEntry[];

/** Base schema package path used by all domain imports. */
const SCHEMA_PACKAGE = '@d1/main/schema';

describe('architectural fitness: schema ownership', () => {
  it('should have schema import data (zero or more entries)', () => {
    expect(__ARCH_IMPORTS__.length).toBeGreaterThanOrEqual(0);
  });

  for (const entry of __ARCH_IMPORTS__) {
    for (const importPath of entry.imports) {
      const label = `${entry.domain}/${entry.file}`;

      if (importPath === SCHEMA_PACKAGE) {
        // Bare barrel import — not allowed in template (no exemptions configured)
        it(`${label} should not use bare schema import`, () => {
          expect.fail(
            `Module '${entry.domain}' uses bare import '${importPath}'. ` +
              `Use '${SCHEMA_PACKAGE}/${entry.domain}' instead to preserve domain ownership boundaries.`,
          );
        });
      } else if (importPath.startsWith(SCHEMA_PACKAGE + '/')) {
        // Sub-path import — must match the file's own domain
        const schemaDomain = importPath.slice(SCHEMA_PACKAGE.length + 1);

        it(`${label} should only import from its own schema (${entry.domain})`, () => {
          expect(
            schemaDomain,
            `Cross-domain schema import detected in '${label}': ` +
              `imports '${importPath}' but belongs to domain '${entry.domain}'. ` +
              `Each domain module must only import from '${SCHEMA_PACKAGE}/${entry.domain}'.`,
          ).toBe(entry.domain);
        });
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Dependency direction — no cycles between domain modules (workers-modulith.md § 9)
// ---------------------------------------------------------------------------

describe('architectural fitness: dependency direction (no cycles)', () => {
  it('should have module import data (zero or more entries)', () => {
    expect(__MODULE_IMPORTS__.length).toBeGreaterThanOrEqual(0);
  });

  it('should have no circular dependencies between domain modules', () => {
    // Build a directed graph: sourceModule -> Set<targetModule>
    const graph = new Map<string, Set<string>>();
    for (const entry of __MODULE_IMPORTS__) {
      if (entry.sourceModule === entry.targetModule) continue;
      if (!graph.has(entry.sourceModule)) {
        graph.set(entry.sourceModule, new Set());
      }
      graph.get(entry.sourceModule)!.add(entry.targetModule);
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
            `Circular dependency detected: ${cycle.join(' \u2192 ')}. ` +
              'Domain modules must form a directed acyclic graph (see workers-modulith.md \u00A7 9).',
          );
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// No deep imports — cross-module imports use barrel exports (workers-modulith.md § 2)
// ---------------------------------------------------------------------------

describe('architectural fitness: no deep imports', () => {
  it('should not have deep imports into other modules', () => {
    const violations = __MODULE_IMPORTS__.filter((entry) => {
      if (!entry.isDeepImport) return false;
      // Deep imports within the same module are fine
      return entry.sourceModule !== entry.targetModule;
    });

    if (violations.length > 0) {
      const details = violations
        .map((v) => `  ${v.sourceModule}/${v.sourceFile} deep-imports @/${v.targetModule}/...`)
        .join('\n');
      expect.fail(
        `Deep cross-module imports detected:\n${details}\n` +
          'Use barrel imports (@/{module}) instead (see workers-modulith.md \u00A7 2).',
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-domain SQL strings — modules reference only own tables (workers-modulith.md § 7)
// ---------------------------------------------------------------------------

describe('architectural fitness: cross-domain SQL strings', () => {
  it('should have SQL string data (zero or more entries)', () => {
    expect(__SQL_STRINGS__.length).toBeGreaterThanOrEqual(0);
  });

  for (const entry of __SQL_STRINGS__) {
    const ownPrefix = `${entry.module}__`;
    const foreignPrefixes = entry.domainPrefixes.filter((p) => p !== ownPrefix);

    if (foreignPrefixes.length > 0) {
      it(`${entry.module}/${entry.file} should not reference other domains' tables`, () => {
        expect.fail(
          `File '${entry.module}/${entry.file}' contains SQL referencing foreign domain tables: ` +
            `${foreignPrefixes.join(', ')}. ` +
            `Only '${ownPrefix}' prefixed tables are allowed (see modulith.md \u00A7 7).`,
        );
      });
    }
  }
});
