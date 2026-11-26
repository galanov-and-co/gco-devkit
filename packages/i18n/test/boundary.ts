/**
 * The import boundary between this package's entry points.
 *
 * One package serves every place GCO code runs, so each entry point may reach
 * only what its runtime has: only `./react` may import React, and only
 * `./build` may import Node. Anything else would break a
 * Cloudflare Worker, a browser island or Hermes at load time, far from the
 * import that caused it.
 *
 * The check bundles an entry point's source with esbuild (`platform:
 * 'neutral'`, so no runtime's built-ins are assumed) and records every module
 * specifier the bundle reaches, the package's own files and its dependencies'
 * included: a Node import two packages down fails the entry as surely as one in
 * its own source.
 */

import { build, type Plugin } from 'esbuild';
import { builtinModules } from 'node:module';
import path from 'node:path';

/** The kinds of import an entry point must declare before it may use them. */
export type ImportClass = 'node' | 'react';

/**
 * Every entry point the design allows, and what each may import (design §4.7,
 * "Package layout"). An export key missing here fails the boundary test, so a
 * new entry point is declared before it ships.
 */
export const ENTRY_POLICY: Readonly<Record<string, readonly ImportClass[]>> = {
  '.': [],
  './registry': [],
  './workers': [],
  './workers/lean': [],
  './routing': [],
  './react': ['react'],
  './react-native': [],
  './build': ['node'],
  './picker': [],
};

/** Export keys kept for existing imports, each the alias of a policy entry. */
export const ENTRY_ALIASES: Readonly<Record<string, string>> = {
  './polyfill/react-native': './react-native',
};

/**
 * Export keys that serve data files rather than an entry point: each maps to its target in `vendor/`, shipped as is.
 * `./formatjs-data/*` is the locale data the pinned FormatJS dropped and the package carries (decision 78).
 */
export const DATA_EXPORTS: Readonly<Record<string, string>> = {
  './formatjs-data/*': './vendor/formatjs-data/*',
};

/** What an export key may import: its own policy, or its alias target's. */
export function allowedClasses(exportKey: string): readonly ImportClass[] {
  const canonical = ENTRY_ALIASES[exportKey] ?? exportKey;
  const allowed = ENTRY_POLICY[canonical];
  if (allowed === undefined) {
    throw new Error(
      `Export "${exportKey}" is not an entry point the design declares. Add it to ENTRY_POLICY ` +
        '(test/boundary.ts) with the imports its runtime allows, or to ENTRY_ALIASES if it is an alias.',
    );
  }
  return allowed;
}

const NODE_BUILTINS = new Set(builtinModules);
const REACT_SPECIFIER = /^(?:react|react-dom|react-native)(?:\/|$)|^@react-native\//;

/** The class of a module specifier, or `null` for one any runtime may import. */
export function classifySpecifier(specifier: string): ImportClass | null {
  if (specifier.startsWith('node:')) return 'node';
  const firstSegment = specifier.split('/')[0] ?? specifier;
  if (NODE_BUILTINS.has(specifier) || NODE_BUILTINS.has(firstSegment)) return 'node';
  if (REACT_SPECIFIER.test(specifier)) return 'react';
  return null;
}

/**
 * The forbidden-module predicate: the class `specifier` belongs to when that
 * class is not among `allowed`, otherwise `null`.
 */
export function forbiddenClass(specifier: string, allowed: readonly ImportClass[]): ImportClass | null {
  const importClass = classifySpecifier(specifier);
  return importClass !== null && !allowed.includes(importClass) ? importClass : null;
}

/**
 * Node's globals, which a Worker has only under `nodejs_compat`. A static frontend's Worker runs without it (gco-iam's
 * at `compatibility_date = "2026-07-18"`, no flags), where code reaching one fails its request; vitest-pool-workers
 * turns `nodejs_compat` on in its pool from 2026-08-04, so a workerd test passes over the same code. An import is
 * caught by its specifier; these are reached without one.
 */
export const NODE_GLOBALS = ['Buffer', 'clearImmediate', 'global', 'process', 'require', 'setImmediate'] as const;

/**
 * esbuild's `define` replaces only a FREE reference, bare or through `globalThis` or `self`: one bound by a local
 * declaration of the same name is left alone. Each becomes a marker, and the marker in the bundle is the violation.
 *
 * A computed read with a string-literal key (`globalThis['process']`, `self['Buffer']`) is caught too: `define`
 * matches it as it matches the dotted form. What it does not see, by choice: a name destructured from the global
 * object (`const { Buffer } = globalThis`) or reached through a key held in a variable (`globalThis[key]`). What it
 * flags that would be safe: a feature probe, `typeof process !== 'undefined'`, since the marker replaces the operand
 * too. No entry point probes for a Node global today; one that must would need an allowlist here, a cost taken over
 * a check that reads the AST. `import-boundary.integration.test.ts` pins each limit on a name of its own, so a
 * change in any one is seen.
 */
const NODE_GLOBAL_MARKERS: Record<string, string> = Object.fromEntries(
  NODE_GLOBALS.flatMap((name) => [
    [name, `__gcoNodeGlobal_${name}__`],
    [`globalThis.${name}`, `__gcoNodeGlobal_${name}__`],
    [`self.${name}`, `__gcoNodeGlobal_${name}__`],
  ]),
);
const NODE_GLOBAL_MARKER = /__gcoNodeGlobal_(\w+?)__/g;

export interface BoundaryViolation {
  readonly specifier: string;
  readonly importClass: ImportClass;
  /** The importing file, relative to `root`. */
  readonly importer: string;
}

export interface BoundaryReport {
  readonly violations: readonly BoundaryViolation[];
  /** Every file the bundle read, relative to `root`: proof the check saw the code. */
  readonly inputs: readonly string[];
}

/**
 * Bundle `entryFile` and report every import it reaches that `allowed` does not
 * permit, and, unless it may use Node, every free reference to one of Node's
 * globals (`NODE_GLOBALS`) the bundle keeps. An allowed React or Node import is
 * left external, never bundled.
 */
export async function findBoundaryViolations(
  entryFile: string,
  allowed: readonly ImportClass[],
  root: string,
): Promise<BoundaryReport> {
  const violations: BoundaryViolation[] = [];
  const boundary: Plugin = {
    name: 'import-boundary',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, (args) => {
        const forbidden = forbiddenClass(args.path, allowed);
        if (forbidden !== null) {
          violations.push({
            specifier: args.path,
            importClass: forbidden,
            importer: path.relative(root, args.importer),
          });
          return { path: args.path, external: true };
        }
        if (classifySpecifier(args.path) !== null) {
          return { path: args.path, external: true };
        }
        return undefined;
      });
    },
  };

  const nodeAllowed = allowed.includes('node');
  const result = await build({
    entryPoints: [entryFile],
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    mainFields: ['module', 'main'],
    write: false,
    logLevel: 'silent',
    metafile: true,
    absWorkingDir: root,
    plugins: [boundary],
    define: nodeAllowed ? {} : NODE_GLOBAL_MARKERS,
  });

  if (!nodeAllowed) {
    const text = result.outputFiles.map((file) => file.text).join('\n');
    const found = new Set([...text.matchAll(NODE_GLOBAL_MARKER)].map((marker) => marker[1] ?? ''));
    for (const name of [...found].sort()) {
      violations.push({ specifier: name, importClass: 'node', importer: '(a free reference in the bundle)' });
    }
  }

  return { violations, inputs: Object.keys(result.metafile.inputs) };
}
