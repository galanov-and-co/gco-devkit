import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { componentTypesPresent, type Component } from '../engine/template.js';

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

/**
 * Pin for `orval`, written beside the toolkit as the template writes it. The toolkit takes orval as a peer, and pnpm
 * auto-installs an unmet peer at the newest mature version in its range, which can name an `@orval/*` sibling still
 * inside the 7-day gate; the catalog's exact orval closes that (gco-devkit#1232).
 */
const ORVAL_PIN = 'catalog:';

/**
 * The `issues:*` block and its pin, as rendered into `templates/root/package.json.eta`.
 *
 * GENERATED — `scripts/sync-issues-scripts.ts` writes both constants from
 * `@galanov-and-co/issues`'s own `scriptBlock()`, and `sync:issues-scripts:check`
 * (in `quality:local`) fails when this copy or the template's drifts from it. Unlike the
 * OpenAPI block above, which is hand-copied and held in step by a comment, nothing here is
 * typed by hand: edit the package's verb list and re-run the generator.
 */
// BEGIN generated: issues constants — run `pnpm sync:issues-scripts`; never hand-edit
const ISSUES_SCRIPTS: Record<string, string> = {
  'issues:capture': 'pnpm exec issues capture',
  'issues:set': 'pnpm exec issues set',
  'issues:park': 'pnpm exec issues park',
  'issues:reject': 'pnpm exec issues reject',
  'issues:ready': 'pnpm exec issues ready',
  'issues:start': 'pnpm exec issues start',
  'issues:log': 'pnpm exec issues log',
  'issues:add': 'pnpm exec issues add',
  'issues:link': 'pnpm exec issues link',
  'issues:list': 'pnpm exec issues list',
};

const ISSUES_PACKAGE = '@galanov-and-co/issues';

const ISSUES_PIN = 'catalog:';
// END generated: issues constants

interface PackageJson {
  scripts?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * Patch the root `package.json` to carry what the create-mode render would have
 * produced: the worker/go-gated OpenAPI entries, and the UNGATED `issues:*` block.
 *
 * Background: in `create` mode the root `package.json` is rendered once with
 * the final component graph, so the gated entries land correctly. In `add`
 * mode the template renders at project init with zero components — the gated
 * entries are omitted — and nothing later mutates the root manifest. Then
 * `addComponent('worker'|'go', …)` installs a `lefthook` hook
 * (`openapi-codegen-check`) that calls `pnpm openapi:codegen:check`, which
 * pnpm rejects because the script doesn't exist. This helper closes the gap.
 *
 * The two blocks are gated DIFFERENTLY, and deliberately:
 *
 * - **OpenAPI** — applied only for `worker` / `go`, mirroring the template's own
 *   `hasComponentType.worker || hasComponentType.go` gate.
 * - **`issues:*`** — applied for EVERY component type, because the template
 *   renders it ungated: every project gets it, whatever its components. It also
 *   repairs a project scaffolded before the block existed, which is why it is
 *   keyed on nothing at all.
 *
 * Idempotent: every entry is checked-then-added, so repeat calls (e.g. adding a
 * second go after a worker) are a no-op and leave the file byte-unchanged. JSON
 * formatting (2-space indent + trailing newline) matches `writeRootManifest`
 * and `writeInitialConfigs`.
 *
 * Reconciliation: an `issues:*` script present with a DIFFERENT command is
 * rewritten in place — keeping its position — and named on stdout. That matches
 * `issues install-scripts`, which owns the block in a project that already has
 * it; leaving a stale command in place would make the scaffolder and the package
 * disagree about the same key. The OpenAPI block is left alone when present:
 * nothing owns it at runtime, so a local edit there is the project's own.
 *
 * Logging: one `console.log` line when there was nothing to do, and one line per
 * reconciled script. Matches the stdout-only-on-action pattern used elsewhere in
 * the scaffold.
 *
 * @param projectRoot absolute path to the project root (the dir holding
 *                    `package.json` and `.gco.spec.json`).
 * @param component   the component being added — its type selects the OpenAPI
 *                    half only, an HTTP worker's or a go service's
 *                    (`componentTypesPresent`); a host's does not.
 */
export async function updateRootPackageJson(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const pkgPath = path.join(projectRoot, 'package.json');
  const raw = await readFile(pkgPath, 'utf-8');
  const pkg = JSON.parse(raw) as PackageJson;

  const scripts: Record<string, string> = pkg.scripts ?? {};
  const devDeps: Record<string, string> = pkg.devDependencies ?? {};

  let mutated = false;

  const present = componentTypesPresent([component]);
  if (present.worker || present.go) {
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

    if (devDeps['orval'] === undefined) {
      devDeps['orval'] = ORVAL_PIN;
      mutated = true;
    }
  }

  for (const [name, command] of Object.entries(ISSUES_SCRIPTS)) {
    const present = scripts[name];
    if (present === command) continue;
    if (present !== undefined) {
      console.log(
        `root package.json: rewrote ${name}: ${command} (was: ${present})`,
      );
    }
    scripts[name] = command;
    mutated = true;
  }

  if (devDeps[ISSUES_PACKAGE] === undefined) {
    devDeps[ISSUES_PACKAGE] = ISSUES_PIN;
    mutated = true;
  }

  if (!mutated) {
    console.log(`root package.json already carries the scaffolded blocks — skipping`);
    return;
  }

  pkg.scripts = scripts;
  pkg.devDependencies = devDeps;

  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
}
