import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';

/**
 * Scripts gated on `hasComponentType.worker || hasComponentType.go` in
 * `templates/root/package.json.eta`. Kept in lockstep with the template so
 * the add-mode patch is byte-identical to the create-mode render.
 */
const OPENAPI_SCRIPTS: Record<string, string> = {
  'openapi:codegen': 'pnpm exec openapi-codegen',
  'openapi:codegen:check': 'pnpm exec openapi-codegen --check',
  'openapi:manifest:check': 'pnpm exec openapi-manifest-check',
};

/**
 * Pin for `@galanov-and-co/openapi-toolkit` — must match the template's
 * `devDependencies` entry verbatim (`catalog:` resolves at install time
 * against `pnpm-workspace.yaml`).
 */
const OPENAPI_TOOLKIT_PIN = 'catalog:';

interface PackageJson {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Patch the root `package.json` to add the OpenAPI scripts and the
 * `@galanov-and-co/openapi-toolkit` devDependency that the gated section of
 * `templates/root/package.json.eta` would have produced had the template run
 * with the worker/go flag set.
 *
 * Background: in `create` mode the root `package.json` is rendered once with
 * the final component graph, so the gated entries land correctly. In `add`
 * mode the template renders at project init with zero components — the gated
 * entries are omitted — and nothing later mutates the root manifest. Then
 * `addComponent('worker'|'go', …)` installs a `lefthook` hook
 * (`openapi-codegen-check`) that calls `pnpm openapi:codegen:check`, which
 * pnpm rejects because the script doesn't exist. This helper closes the gap.
 *
 * Idempotent: every script/devDep is checked-then-added, so repeat calls
 * (e.g. adding a second go after a worker) are a no-op. JSON formatting
 * (2-space indent + trailing newline) matches `writeRootManifest` and
 * `writeInitialConfigs`.
 *
 * Logging: emits a single `console.log` line on no-op (everything already
 * present) so the caller can see the helper ran. Matches the
 * stdout-only-on-action pattern used elsewhere in the scaffold.
 *
 * @param projectRoot absolute path to the project root (the dir holding
 *                    `package.json` and `.gco.spec.json`).
 * @param component   the component being added — only `worker` / `go`
 *                    trigger the patch. Other types are no-op.
 */
export async function updateRootPackageJson(
  projectRoot: string,
  component: Component,
): Promise<void> {
  if (component.type !== 'worker' && component.type !== 'go') return;

  const pkgPath = path.join(projectRoot, 'package.json');
  const raw = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(raw) as PackageJson;

  const scripts: Record<string, string> = pkg.scripts ?? {};
  const devDeps: Record<string, string> = pkg.devDependencies ?? {};

  let mutated = false;

  for (const [name, command] of Object.entries(OPENAPI_SCRIPTS)) {
    if (scripts[name] === undefined) {
      scripts[name] = command;
      mutated = true;
    }
  }

  if (devDeps['@galanov-and-co/openapi-toolkit'] === undefined) {
    devDeps['@galanov-and-co/openapi-toolkit'] = OPENAPI_TOOLKIT_PIN;
    mutated = true;
  }

  if (!mutated) {
    console.log(
      `root package.json already has openapi scripts + toolkit devDep — skipping`,
    );
    return;
  }

  pkg.scripts = scripts;
  pkg.devDependencies = devDeps;

  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
}
