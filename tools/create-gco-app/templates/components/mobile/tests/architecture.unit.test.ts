/**
 * Architectural fitness test (Jest flavor, ported from the worker's Vitest one
 * — `portfolio/rules/mobile/code-quality.md` §3). Enforces the modulith rules over `src/modules/<domain>/`:
 *   - no deep cross-module imports (use the module barrel `@/modules/<domain>`)
 *   - no circular dependencies between domain modules
 *
 * Metadata is scanned from disk at test time (Node context) rather than via a
 * bundler `define`, since jest-expo has no Vite `define`. Passes trivially with
 * zero domain modules (template baseline) and activates automatically as
 * modules are added. The `local/module-boundary` ESLint rule is the lint-time
 * backstop; this test additionally catches cycles.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const MODULES_ROOT = path.resolve(__dirname, '../src/modules');

interface CrossModuleImport {
  sourceModule: string;
  sourceFile: string;
  targetModule: string;
  isDeepImport: boolean;
}

function listModules(): string[] {
  if (!existsSync(MODULES_ROOT)) return [];
  return readdirSync(MODULES_ROOT).filter((name) =>
    statSync(path.join(MODULES_ROOT, name)).isDirectory(),
  );
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const IMPORT_RE =
  /(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const MODULE_SPECIFIER_RE = /^@\/modules\/([^/]+)(\/.*)?$/;

function collectCrossModuleImports(): CrossModuleImport[] {
  const results: CrossModuleImport[] = [];
  for (const moduleName of listModules()) {
    for (const file of collectSourceFiles(path.join(MODULES_ROOT, moduleName))) {
      const source = readFileSync(file, 'utf-8');
      const relFile = path.relative(MODULES_ROOT, file);
      let match: RegExpExecArray | null;
      IMPORT_RE.lastIndex = 0;
      while ((match = IMPORT_RE.exec(source)) !== null) {
        const specifier = match[1] ?? match[2];
        if (!specifier) continue;
        const parsed = MODULE_SPECIFIER_RE.exec(specifier);
        if (!parsed) continue;
        const targetModule = parsed[1]!;
        if (targetModule === moduleName) continue; // intra-module import — fine
        results.push({
          sourceModule: moduleName,
          sourceFile: relFile,
          targetModule,
          isDeepImport: Boolean(parsed[2]), // anything past the barrel is deep
        });
      }
    }
  }
  return results;
}

const crossModuleImports = collectCrossModuleImports();

describe('architectural fitness: no deep cross-module imports', () => {
  it('has import metadata (zero or more entries)', () => {
    expect(crossModuleImports.length).toBeGreaterThanOrEqual(0);
  });

  it('imports other modules only through their barrel', () => {
    const violations = crossModuleImports
      .filter((entry) => entry.isDeepImport)
      .map((v) => `${v.sourceFile} deep-imports @/modules/${v.targetModule}/...`);
    // On failure jest prints the offending list; the barrel is the fix.
    expect(violations).toEqual([]);
  });
});

describe('architectural fitness: dependency direction (no cycles)', () => {
  it('has no circular dependencies between domain modules', () => {
    const graph = new Map<string, Set<string>>();
    for (const entry of crossModuleImports) {
      if (!graph.has(entry.sourceModule)) graph.set(entry.sourceModule, new Set());
      graph.get(entry.sourceModule)!.add(entry.targetModule);
    }

    const visited = new Set<string>();
    const inStack = new Set<string>();
    const stack: string[] = [];
    let firstCycle: string[] | null = null;

    function findCycle(node: string): string[] | null {
      visited.add(node);
      inStack.add(node);
      stack.push(node);
      for (const neighbor of graph.get(node) ?? new Set<string>()) {
        if (inStack.has(neighbor)) {
          return [...stack.slice(stack.indexOf(neighbor)), neighbor];
        }
        if (!visited.has(neighbor)) {
          const cycle = findCycle(neighbor);
          if (cycle) return cycle;
        }
      }
      inStack.delete(node);
      stack.pop();
      return null;
    }

    for (const node of graph.keys()) {
      if (visited.has(node)) continue;
      firstCycle ??= findCycle(node);
    }

    // On failure this prints the offending cycle as `[a, b, a]`.
    expect(firstCycle).toBeNull();
  });
});
