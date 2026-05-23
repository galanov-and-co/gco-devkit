/**
 * Phase-1 local-deps linking fixup (execution plan §6.1, §6.8).
 *
 * `useLocalDeps()` writes the `link:` references for the current devkit
 * checkout into the scaffold's `package.json` `pnpm.overrides`. That is correct
 * for pnpm ≤ 10 — but the scaffolds pin `pnpm@11` via `packageManager`, and
 * pnpm 11 NO LONGER reads `pnpm.overrides` from `package.json`: at a workspace
 * root it only honours an `overrides:` block in `pnpm-workspace.yaml`.
 *
 * Without this fixup, a T2/T3 `pnpm install` would silently IGNORE every
 * `link:` override and resolve `@galanov-and-co/*` from the published registry
 * instead of THIS checkout — defeating the entire point of the acceptance
 * suite (§6.1: "test THIS code, not published packages"). The failure is
 * invisible: the install succeeds, the checks run, they just run against the
 * wrong code.
 *
 * `mirrorOverridesToWorkspace` copies the `pnpm.overrides` map from
 * `package.json` into `pnpm-workspace.yaml`'s `overrides:` key so pnpm 11
 * actually applies the links. It is idempotent and a no-op when there are no
 * overrides (e.g. `linkLocalDeps: false`).
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

/** Read a JSON file as an object; throws on a non-object document. */
async function readJsonObject(file: string): Promise<Record<string, unknown>> {
  const raw: unknown = JSON.parse(await readFile(file, 'utf-8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${file} must contain a JSON object.`);
  }
  return raw as Record<string, unknown>;
}

/** Extract the `pnpm.overrides` string→string map from a parsed package.json. */
function readPackageOverrides(
  pkg: Record<string, unknown>,
): Record<string, string> {
  const pnpm = pkg['pnpm'];
  if (!pnpm || typeof pnpm !== 'object') return {};
  const overrides = (pnpm as Record<string, unknown>)['overrides'];
  if (!overrides || typeof overrides !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * Mirror the scaffold's `package.json` `pnpm.overrides` into its
 * `pnpm-workspace.yaml` `overrides:` block so pnpm 11 applies them.
 *
 * Returns the number of overrides mirrored (0 = nothing to do). Existing
 * `overrides:` entries in `pnpm-workspace.yaml` are preserved; the
 * `package.json` entries win on a key collision (they are the freshly-written
 * `link:` refs).
 */
export async function mirrorOverridesToWorkspace(
  projectDir: string,
): Promise<number> {
  const pkgPath = path.join(projectDir, 'package.json');
  const wsPath = path.join(projectDir, 'pnpm-workspace.yaml');

  const pkg = await readJsonObject(pkgPath);
  const overrides = readPackageOverrides(pkg);
  if (Object.keys(overrides).length === 0) return 0;

  let wsDoc: unknown;
  try {
    wsDoc = parseYaml(await readFile(wsPath, 'utf-8'));
  } catch {
    wsDoc = {};
  }
  const ws: Record<string, unknown> =
    wsDoc && typeof wsDoc === 'object' && !Array.isArray(wsDoc)
      ? (wsDoc as Record<string, unknown>)
      : {};

  const existing =
    ws['overrides'] && typeof ws['overrides'] === 'object'
      ? (ws['overrides'] as Record<string, unknown>)
      : {};
  ws['overrides'] = { ...existing, ...overrides };

  await writeFile(wsPath, stringifyYaml(ws), 'utf-8');
  return Object.keys(overrides).length;
}
