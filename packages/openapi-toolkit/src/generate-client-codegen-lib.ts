/**
 * Shared library for client-codegen orchestration.
 *
 * Exported for unit testing. Not intended for direct external consumption.
 *
 * Provides:
 * - `buildClientOrvalConfig`  — build an Orval config object for a calls edge
 * - `buildClientTs`           — generate the client.ts file content string
 * - `resolveCallsEdges`       — extract all TS caller → called component edges
 * - `expectedClientDirNames`  — derive expected client dir names for a caller
 * - `findOrphanClientDirs`    — detect orphaned generated client directories
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Options } from 'orval';

import type { ClientMode, ComponentConfig, Config } from './config-types.js';
import { createOrvalConfig } from './create-orval-config.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A single caller → called edge in the component graph.
 * Used to drive Orval invocation and client.ts generation.
 */
export interface CallsEdge {
  /** The component that declares the `calls` relationship. */
  caller: ComponentConfig;
  /** The component being called (must have an `api` block). */
  called: ComponentConfig;
}

/** Parameters for building the Orval config for one calls edge. */
export interface BuildClientOrvalConfigParams {
  /** Absolute path to the caller component's directory. */
  callerAbsPath: string;
  /** Absolute path to packages/openapi/dist/ (where bundled specs live). */
  openapiDistDir: string;
  /** The called component (must have an `api` block). */
  called: ComponentConfig;
  /**
   * Client flavour for this edge, taken from the CALLER's `clientMode`.
   * Omitted → `fetch` (historical default; frontend/worker unchanged).
   */
  clientMode?: ClientMode;
}

/** Parameters for building the client.ts template string. */
export interface BuildClientTsParams {
  /** The api.prefix of the called component (e.g. "/api"). */
  apiPrefix: string;
  /** The CALLER's client flavour. `react-query` rejects on a non-2xx; omitted → `fetch`, which returns the wrapper. */
  clientMode?: ClientMode;
}

// ---------------------------------------------------------------------------
// Edge resolution
// ---------------------------------------------------------------------------

/**
 * Extract all calls edges where the caller is a TypeScript component.
 *
 * A component is TypeScript if it has a `package.json` (detected from config;
 * language detection at runtime is done by the orchestrator). We rely on the
 * caller's component config to filter — Go components will be filtered at
 * orchestration time when we check the component's language.
 *
 * This function returns ALL edges so the orchestrator can filter by language.
 * Edges where the called component has no `api` block are filtered out
 * defensively (validation rule 5 in the config parser already enforces this).
 */
export function resolveCallsEdges(config: Config): CallsEdge[] {
  const byName = new Map<string, ComponentConfig>();
  for (const c of config.components) {
    byName.set(c.name, c);
  }

  const edges: CallsEdge[] = [];

  for (const caller of config.components) {
    for (const calledName of caller.calls ?? []) {
      const called = byName.get(calledName);
      if (called === undefined) {
        // config-parser already validates this — guard for safety
        throw new Error(`Component "${caller.name}" calls unknown component "${calledName}"`);
      }
      // Defensively filter out called components without an api block.
      // The config parser (validation rule 5) already rejects these, so this
      // is a safety net for callers that bypass validation.
      if (called.api === undefined) {
        continue;
      }
      edges.push({ caller, called });
    }
  }

  return edges;
}

// ---------------------------------------------------------------------------
// Orval config generation
// ---------------------------------------------------------------------------

/**
 * Build an Orval config object (in-memory) for one calls edge.
 *
 * - input: absolute path to `packages/openapi/dist/{called.api.openapi}`
 * - output: `{callerAbsPath}/src/generated/clients/{called.name}/` (directory)
 * - client: the caller's `clientMode` ('fetch' default, or 'react-query'),
 *   mode: 'tags-split' (one file per tag + barrel index.ts)
 * - mutator: points to the generated client.ts (written before Orval runs)
 *
 * @returns Record<string, Options> suitable for passing to `generate()` from orval.
 */
export function buildClientOrvalConfig(
  params: BuildClientOrvalConfigParams,
): Record<string, Options> {
  const { callerAbsPath, openapiDistDir, called, clientMode = 'fetch' } = params;

  if (!called.api) {
    throw new Error(
      `Cannot build Orval config for called component "${called.name}": no api block`,
    );
  }

  const specAbsPath = path.join(openapiDistDir, called.api.openapi);
  const outputAbsPath = path.join(callerAbsPath, 'src', 'generated', 'clients', called.name);
  const mutatorAbsPath = path.join(
    callerAbsPath,
    'src',
    'generated',
    'clients',
    called.name,
    'client.ts',
  );

  // Orval config paths are relative to the caller's directory.
  // We pass absolute paths and let Orval resolve them — Orval accepts both.
  return createOrvalConfig({
    specName: called.name,
    inputPath: specAbsPath,
    output: outputAbsPath,
    mode: 'tags-split',
    client: clientMode,
    mutator: { path: mutatorAbsPath, name: 'customInstance' },
  });
}

// ---------------------------------------------------------------------------
// client.ts template
// ---------------------------------------------------------------------------

/**
 * Generate the content of the `client.ts` file placed alongside the
 * Orval-generated `index.ts`.
 *
 * The generated file:
 * - imports `createClient` from the toolkit client subpath
 * - creates an isolated client instance with the called component's `api.prefix`
 * - exports `customInstance` as a named async function (required by Orval's
 *   static mutator analysis — it must see `export ... function customInstance`)
 * - exports `configure` for runtime customization by consuming code
 * - in `react-query` mode, rejects on a non-2xx and exports `ErrorType`, which Orval detects and uses as each hook's
 *   `TError`, because TanStack Query only enters its error state on a rejection
 *
 * @param params.apiPrefix - api.prefix of the called component (e.g. "/api").
 * @param params.clientMode - the caller's client flavour.
 */
export function buildClientTs(params: BuildClientTsParams): string {
  const { apiPrefix, clientMode = 'fetch' } = params;
  const rejects = clientMode === 'react-query';
  return [
    `// This file is auto-generated by openapi-toolkit. Do not edit manually.`,
    `// Re-run "pnpm openapi:codegen" to regenerate.`,
    ``,
    `import { createClient${rejects ? ', type ApiError' : ''} } from "@galanov-and-co/openapi-toolkit/client";`,
    ``,
    `const _client = createClient("${apiPrefix}", { httpErrors: "${rejects ? 'reject' : 'return'}" });`,
    ``,
    ...(rejects
      ? [
          `/** What a generated hook's \`error\` holds for a non-2xx response. */`,
          `export type ErrorType<TData> = ApiError<TData>;`,
          ``,
        ]
      : []),
    `/** Runtime configuration — call before making API requests. */`,
    `export const configure = _client.configure;`,
    ``,
    `/**`,
    ` * Orval mutator function. Called by generated API functions for every request.`,
    ` * Exported as a named function so Orval's static mutator analysis can detect it.`,
    ` */`,
    `export async function customInstance<T>(url: string, options?: RequestInit): Promise<T> {`,
    `  return _client.customInstance<T>(url, options);`,
    `}`,
    ``,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Output path helpers (exported for test assertions)
// ---------------------------------------------------------------------------

/**
 * Compute the absolute path of the generated client directory for a calls edge.
 */
export function clientOutputDir(callerAbsPath: string, calledName: string): string {
  return path.join(callerAbsPath, 'src', 'generated', 'clients', calledName);
}

/**
 * Compute the absolute path of the `src/generated/clients/` root for a caller.
 */
export function clientsRootDir(callerAbsPath: string): string {
  return path.join(callerAbsPath, 'src', 'generated', 'clients');
}

/**
 * Compute the set of expected client directory names (not full paths) for a
 * caller, derived from the current `calls` edges in the config.
 *
 * @param config        - Full validated config.
 * @param callerName    - The component name of the caller.
 * @returns Set of called component names that are expected to have a generated
 *   client directory under `src/generated/clients/`.
 */
export function expectedClientDirNames(config: Config, callerName: string): Set<string> {
  const edges = resolveCallsEdges(config);
  const names = new Set<string>();
  for (const { caller, called } of edges) {
    if (caller.name === callerName) {
      names.add(called.name);
    }
  }
  return names;
}

/**
 * Detect orphaned subdirectories under `src/generated/clients/` for a caller.
 *
 * An orphan is a directory that exists on disk but is NOT in the expected set
 * (i.e. the corresponding `calls` edge has been removed from config.yaml).
 *
 * @param callerAbsPath - Absolute path to the caller component's directory.
 * @param expected      - Set of expected called component names.
 * @returns Array of absolute paths to orphaned client directories.
 */
export function findOrphanClientDirs(callerAbsPath: string, expected: Set<string>): string[] {
  const clientsRoot = clientsRootDir(callerAbsPath);
  if (!fs.existsSync(clientsRoot)) {
    return [];
  }
  const orphans: string[] = [];
  for (const entry of fs.readdirSync(clientsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!expected.has(entry.name)) {
      orphans.push(path.join(clientsRoot, entry.name));
    }
  }
  return orphans;
}

/**
 * Compute the absolute path of the generated index.ts for a calls edge.
 */
export function clientIndexPath(callerAbsPath: string, calledName: string): string {
  return path.join(clientOutputDir(callerAbsPath, calledName), 'index.ts');
}

/**
 * Compute the absolute path of the generated client.ts for a calls edge.
 */
export function clientTsPath(callerAbsPath: string, calledName: string): string {
  return path.join(clientOutputDir(callerAbsPath, calledName), 'client.ts');
}
