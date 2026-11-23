#!/usr/bin/env tsx
/**
 * Run the generated project's own `format:check` against the TEMPLATES, here.
 *
 * Nothing in devkit used to look at `templates/` for formatting: `pnpm lint:code` is
 * `eslint . --max-warnings 0` with `templates/**` in its ignore list, and prettier was not in
 * this package's `quality:local` at all. So a prettier violation in a template
 * that is copied VERBATIM into every generated project survived `tsc`, eslint,
 * the whole unit suite and a full structure tier, and surfaced only when the run tier rendered a
 * project and ran the generated `format:check` — a ~16-minute gate for a
 * two-second answer. (`ffba0d9`: `scripts/a11y/accessibility-tester.ts` and
 * `tests/unit/seo.unit.test.ts`, both plain `.ts`.)
 *
 * ── What this checks, and how faithfully ─────────────────────────────────────
 * Each template workspace ships the `prettier.config.cjs` and `.prettierignore`
 * it will have in the generated project, and prettier resolves both by walking
 * up from the file it is formatting. Running `prettier --check .` from INSIDE
 * each template directory therefore uses the same config, the same ignore file
 * and the same plugins the project will — which is why the plugins are devkit
 * devDependencies pinned to the scaffold catalog, and why the invocation is
 * per-workspace rather than one sweep from the package root.
 *
 * ── The blind spot, named ────────────────────────────────────────────────────
 * `.eta` templates are NOT covered. Prettier infers a parser from the extension
 * and skips `.eta` when expanding a directory, and there is nothing to infer:
 * the file only becomes TypeScript, JSON or Astro after rendering. A formatting
 * violation inside an `.eta` is still invisible until the run tier renders it. This gate
 * covers the verbatim-copied files — which is where the escape that motivated
 * it lived, and where the majority of template source lives.
 *
 * ── The version trap, measured ───────────────────────────────────────────────
 * Prettier's OUTPUT is version-dependent. Measured while building this gate:
 * 3.8.3 and 3.9.6 disagree about
 * `website/scripts/performance/performance-budgets-parser.ts` in OPPOSITE
 * directions — each reports the other's formatting as a violation. Devkit's
 * lockfile held 3.8.3 (deduped from another package) while a scaffold created
 * that day resolved 3.9.6 under the caret the catalog then held, so the first
 * run of this gate reported a template defect that did not exist, and "fixing"
 * it would have broken the generated project's own `format:check`. The catalog
 * now pins prettier and its two plugins exactly, equal to this package's
 * devDependencies, so devkit runs the formatter every scaffold installs.
 * `check-template-formatting.unit.test.ts` fails when the three stop agreeing,
 * and the version is still PRINTED on every run and named first on failure.
 */

import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getDependencySources } from '../src/dependencies/sources.js';

/** `tools/create-gco-app` — the package this script belongs to. */
const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');
const TEMPLATES_DIR = path.join(PACKAGE_ROOT, 'templates');

/**
 * The one command every template workspace's `format:check` runs. Pinned rather
 * than executed as a string: this script runs a known argv, and
 * `check-template-formatting.unit.test.ts` fails if a template ever declares
 * something else, so the two cannot drift apart silently.
 */
export const TEMPLATE_FORMAT_CHECK_SCRIPT = 'prettier --check .';

/** Extracts a `package.json`/`package.json.eta`'s `format:check`, if it has one. */
function formatCheckScript(manifest: string): string | undefined {
  // A `package.json.eta` is not parseable JSON — it carries `<%= … %>` tags — so
  // the value is read textually. Templates author these by hand from one shape.
  return /"format:check"\s*:\s*"([^"]*)"/.exec(manifest)?.[1];
}

/** One template directory whose own `format:check` is a prettier run. */
export interface TemplateFormatWorkspace {
  /** Path relative to `templates/`, POSIX-separated. */
  readonly dir: string;
  /** The `format:check` the generated project will run there. */
  readonly script: string;
}

/**
 * Every template directory that becomes a prettier-checked workspace.
 *
 * DERIVED, not listed: a directory qualifies when its manifest declares a
 * `format:check` that runs prettier. That is exactly the property that matters —
 * "the generated project prettier-checks these files" — so a new template
 * workspace is picked up the day it ships one, and `templates/root` is excluded
 * for the right reason rather than by name: its `format:check` is
 * `pnpm -r … run --if-present format:check`, an aggregator over the others, and
 * `pnpm -r` does not include the workspace root itself.
 */
export async function findTemplateFormatWorkspaces(
  templatesDir: string = TEMPLATES_DIR,
): Promise<TemplateFormatWorkspace[]> {
  const found: TemplateFormatWorkspace[] = [];

  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Never a template source, and after a hand-run template test it is the
        // largest thing in the tree.
        if (entry.name === 'node_modules') continue;
        await walk(abs);
      } else if (entry.name === 'package.json' || entry.name === 'package.json.eta') {
        const script = formatCheckScript(await readFile(abs, 'utf-8'));
        if (script?.includes('prettier')) {
          found.push({
            dir: path.relative(templatesDir, dir).split(path.sep).join('/'),
            script,
          });
        }
      }
    }
  }

  await walk(templatesDir);
  return found.sort((a, b) => a.dir.localeCompare(b.dir));
}

/** Prettier's CLI path and version, resolved from this package's own install. */
export function resolvePrettier(): { bin: string; version: string } {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve('prettier/package.json');
  const manifest = require(manifestPath) as { version: string };
  return {
    bin: path.join(path.dirname(manifestPath), 'bin/prettier.cjs'),
    version: manifest.version,
  };
}

/**
 * The prettier pin the scaffold catalog hands every generated project.
 *
 * Throws when it is gone: the pin is what makes devkit's own prettier version
 * meaningful, and printing "the catalog pins nothing" next to a verdict about
 * formatting would be worse than stopping.
 */
export async function scaffoldCatalogPrettierPin(): Promise<string> {
  const pin = (await getDependencySources()).catalog['prettier'];
  if (pin === undefined) {
    throw new Error(
      'check-template-formatting: the scaffold catalog no longer pins prettier, ' +
        'so there is nothing to compare devkit\'s own version against.',
    );
  }
  return pin;
}

async function main(): Promise<void> {
  const workspaces = await findTemplateFormatWorkspaces();
  if (workspaces.length === 0) {
    // Zero workspaces and zero violations are the same exit code, so an empty
    // discovery would report a clean tree it never looked at.
    console.error(
      'check-template-formatting: found NO template workspace declaring a ' +
        `prettier "format:check" under ${TEMPLATES_DIR}. The discovery is broken, ` +
        'not the templates — a green run here would prove nothing.',
    );
    process.exit(1);
  }

  const { bin, version } = resolvePrettier();
  const catalogPin = await scaffoldCatalogPrettierPin();
  console.log(
    `check-template-formatting: prettier ${version} ` +
      `(scaffold catalog pins ${catalogPin})`,
  );

  const failed: string[] = [];
  for (const workspace of workspaces) {
    console.log(`\n▸ templates/${workspace.dir} — ${TEMPLATE_FORMAT_CHECK_SCRIPT}`);
    const result = spawnSync(process.execPath, [bin, '--check', '.'], {
      cwd: path.join(TEMPLATES_DIR, workspace.dir),
      stdio: 'inherit',
    });
    if (result.status !== 0) failed.push(`templates/${workspace.dir}`);
  }

  if (failed.length > 0) {
    console.error(
      `\ncheck-template-formatting: prettier ${version} reports ` +
        `${failed.length} of ${workspaces.length} template workspace(s) not ` +
        `clean: ${failed.join(', ')}.\n` +
        `Check the VERSION before the file: prettier's output changes between ` +
        `minors, the catalog pins ${catalogPin}, and a devkit/scaffold ` +
        `skew reads exactly like a template defect.\n` +
        `If the versions agree, fix the files where they live — running ` +
        `\`prettier --write .\` inside the directory uses the same config, ` +
        `ignore file and plugins the generated project will.`,
    );
    process.exit(1);
  }
  console.log(
    `\n✔ ${workspaces.length} template workspaces are prettier-clean under ${version}.`,
  );
}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entrypoint === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
