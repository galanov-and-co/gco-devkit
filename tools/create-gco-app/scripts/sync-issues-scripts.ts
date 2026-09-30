#!/usr/bin/env tsx
/**
 * Generate the scaffolded `issues:*` block from the package that owns it.
 *
 * ── Why this exists (plan phase 7, D13) ──────────────────────────────────────
 * After phase 7 the same script block lives in three places: `@galanov-and-co/issues`'s own
 * `install-scripts` writer, this repo's root template (`templates/root/package.json.eta`),
 * and the add-mode patcher (`src/scaffold/update-root-package-json.ts`). The patcher's
 * OpenAPI block is hand-copied and held in step by a comment — a convention whose failure
 * mode is silent and only visible in a project scaffolded months later.
 *
 * So the two copies are GENERATED, from `scriptBlock()`: the very function
 * `issues install-scripts` writes with, not a re-declaration of its verb list. A verb added
 * to the package changes both copies the next time this runs, and
 * `sync:issues-scripts:check` — which is in `quality:local`, beside
 * `sync:formatjs-locale-data:check` — fails where it has not.
 *
 * ── What this does NOT prove ─────────────────────────────────────────────────
 * That the copies agree with each other. It cannot prove they agree with what the package
 * writes at runtime into a real project: a generator can be correct while ordering,
 * quoting or command spelling differ once the package's writer touches the file. The test
 * for that is `acceptance/tests/t2-issues-scripts.acceptance.test.ts`, which runs
 * `issues install-scripts --check` against a freshly scaffolded project.
 *
 * NOTHING RUNS IT ON A PULL REQUEST. `test:acceptance` appears in no workflow — `devkit-ci.yml`
 * runs `pnpm -r --workspace-concurrency=1 --if-present run test`, which uses `vitest.config.ts` and never
 * `vitest.acceptance.config.ts` — so that acceptance test is an operator-run check, not a gate
 * (galanov-and-co/gco-devkit#437). The gate that does run on every pull request is
 * `scripts/sync-issues-scripts.unit.test.ts`, which asserts the checked-in copies and proves
 * this script can go red; it is what keeps a stale copy out of a merge.
 *
 * ── `--root` ─────────────────────────────────────────────────────────────────
 * The directory holding the generated copies; defaults to this package. It exists so the
 * check can be PROVEN able to fail — against a copy generated from a different verb list —
 * without corrupting the checked-in tree to do it.
 *
 * Usage:
 *   tsx scripts/sync-issues-scripts.ts            # write the copies
 *   tsx scripts/sync-issues-scripts.ts --check    # exit 1 when a copy is stale
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { scriptBlock } from '@galanov-and-co/issues';

/** `tools/create-gco-app` — the package this script belongs to. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The devDependency pin the scaffolded manifest carries.
 *
 * `catalog:` resolves at install time against `dependencies/pnpm/pnpm-workspace.yaml`,
 * whose `@galanov-and-co/issues` entry `sync:internal-deps` maintains as a caret. That is
 * how every other `@galanov-and-co/*` devDependency in the template is pinned, and it keeps
 * `portfolio/rules/packages/shared-packages.md` §2's caret requirement in one place.
 * Declared HERE, once, and written into both copies — never typed into either.
 */
export const ISSUES_PIN = 'catalog:';

/** The package the block installs and the copies depend on. */
export const ISSUES_PACKAGE = '@galanov-and-co/issues';

/** One region a generated body is spliced into, keyed by the file that carries it. */
interface Region {
  /** Path relative to the root, POSIX-separated. */
  readonly file: string;
  /** Marker name — the text between `BEGIN generated: ` and the end of the line. */
  readonly name: string;
  /** Renders the region's body (no trailing newline) from the block. */
  readonly render: (scripts: Record<string, string>) => string;
}

const BEGIN = 'BEGIN generated: ';
const END = 'END generated: ';

/** `"issues:capture": "pnpm exec issues capture",` — JSON entries at the given indent. */
function jsonEntries(entries: [string, string][], indent: string): string {
  return entries
    .map(([key, value]) => `${indent}${JSON.stringify(key)}: ${JSON.stringify(value)},`)
    .join('\n');
}

/** `'issues:capture': 'pnpm exec issues capture',` — TypeScript entries at the given indent. */
function tsEntries(entries: [string, string][], indent: string): string {
  return entries.map(([key, value]) => `${indent}'${key}': '${value}',`).join('\n');
}

export const REGIONS: readonly Region[] = [
  {
    file: 'templates/root/package.json.eta',
    name: 'issues scripts',
    render: (scripts) => jsonEntries(Object.entries(scripts), '    '),
  },
  {
    file: 'templates/root/package.json.eta',
    name: 'issues devDependency',
    render: () => `    ${JSON.stringify(ISSUES_PACKAGE)}: ${JSON.stringify(ISSUES_PIN)},`,
  },
  {
    file: 'src/scaffold/update-root-package-json.ts',
    name: 'issues constants',
    render: (scripts) =>
      [
        'const ISSUES_SCRIPTS: Record<string, string> = {',
        tsEntries(Object.entries(scripts), '  '),
        '};',
        '',
        `const ISSUES_PACKAGE = '${ISSUES_PACKAGE}';`,
        '',
        `const ISSUES_PIN = '${ISSUES_PIN}';`,
      ].join('\n'),
  },
];

/**
 * Replace one marked region's body. Throws when the markers are absent or out of order —
 * a generator that silently writes nothing is how a stale copy survives its own gate.
 */
export function spliceRegion(text: string, name: string, body: string): string {
  const begin = new RegExp(`^.*${BEGIN}${name}.*$`, 'm').exec(text);
  const end = new RegExp(`^.*${END}${name}.*$`, 'm').exec(text);
  if (begin === null || end === null) {
    throw new Error(
      `sync-issues-scripts: no \`${BEGIN}${name}\` / \`${END}${name}\` marker pair. ` +
        `The generated region cannot be located, so nothing was written.`,
    );
  }
  const bodyStart = begin.index + begin[0].length + 1;
  if (end.index < bodyStart) {
    throw new Error(`sync-issues-scripts: \`${END}${name}\` precedes its BEGIN marker.`);
  }
  return `${text.slice(0, bodyStart)}${body}\n${text.slice(end.index)}`;
}

export interface SyncOptions {
  /** Directory holding the generated copies. Defaults to this package. */
  readonly root?: string;
  /** The block to generate from. Defaults to what the package itself writes. */
  readonly scripts?: Record<string, string>;
  /** Report instead of writing. */
  readonly check?: boolean;
}

/**
 * Write (or, with `check`, verify) every generated region.
 *
 * In check mode the stale files are named in the thrown error, so the gate says which copy
 * drifted rather than only that one did.
 */
export async function syncIssuesScripts(options: SyncOptions = {}): Promise<string[]> {
  const root = options.root ?? PACKAGE_ROOT;
  const scripts = options.scripts ?? scriptBlock();

  const wanted = new Map<string, string>();
  for (const region of REGIONS) {
    const file = path.join(root, region.file);
    const current = wanted.get(file) ?? (await readFile(file, 'utf-8'));
    wanted.set(file, spliceRegion(current, region.name, region.render(scripts)));
  }

  const stale: string[] = [];
  for (const [file, expected] of wanted) {
    const actual = await readFile(file, 'utf-8');
    if (actual === expected) continue;
    stale.push(path.relative(root, file));
    if (!options.check) await writeFile(file, expected, 'utf-8');
  }

  if (options.check && stale.length > 0) {
    throw new Error(
      `The scaffolded issues:* block is stale in ${stale.join(', ')}; ` +
        `run pnpm sync:issues-scripts.`,
    );
  }
  return stale;
}

if (path.resolve(process.argv[1] ?? '') === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const rootFlag = argv.indexOf('--root');
  await syncIssuesScripts({
    check: argv.includes('--check'),
    ...(rootFlag === -1 ? {} : { root: path.resolve(argv[rootFlag + 1] ?? '') }),
  });
}
