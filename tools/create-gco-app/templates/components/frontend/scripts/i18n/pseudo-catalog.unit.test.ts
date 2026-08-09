/**
 * The drift check's three states, each demonstrated rather than asserted about:
 * it FAILS on a hand-edited catalog, PASSES on a generated one, and NO-OPS with
 * a named reason on a project declaring no pseudo-locale.
 *
 * The no-op is the state most worth a test. A scaffolded project DOES declare a
 * pseudo-locale, so the no-op is now the OPT-OUT path — a project that removed
 * it, or one scaffolded before it existed — and that is what makes it worth
 * pinning rather than less: its failure mode is silence. A check that no-ops for
 * the WRONG reason (a manifest it could not find, a locale list it could not
 * read) exits 0 exactly like a check that no-ops for the right one, and the
 * wrong reason would now be a project whose gate quietly stopped grading it.
 * So the reason is part of the contract and is asserted on, not just the status.
 *
 * The last group SPAWNS THE CLI rather than calling the module, because the CLI
 * is what `pnpm i18n:pseudo:check` and the CI step actually run and none of its
 * contract is reachable from the module: the `--check` flag, the component
 * directory, the stdout/stderr split, and the exit code. Remove
 * `pseudo-catalog-cli.ts`'s failing exit code and the check reports success on a
 * hand-edited catalog forever while every module-level test above stays green.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';

import {
  MANIFEST_FILENAME,
  REGENERATE_COMMAND,
  isFailure,
  planFor,
  readDeclaration,
  runPseudoCatalog,
} from './pseudo-catalog.ts';
import { pseudoLocalizeCatalogJson } from './pseudo-transform.ts';

const DEFAULT_CATALOG = JSON.stringify(
  {
    $schema: 'https://inlang.com/schema/inlang-message-format',
    'home.tagline': 'Your application is ready.',
    'home.markupExample': 'Use the {#strong}counter{/strong} below.',
  },
  null,
  2,
);

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * A minimal project: a manifest at the root and a frontend component two levels
 * down, which is the real depth (`<project>/frontend/<name>/`) and therefore the
 * depth the manifest walk must cross.
 */
async function makeProject(locales: string[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'gco-pseudo-'));
  created.push(root);
  const componentDir = path.join(root, 'frontend', 'main');
  await mkdir(path.join(componentDir, 'messages'), { recursive: true });
  await writeFile(
    path.join(root, MANIFEST_FILENAME),
    JSON.stringify({ i18n: { defaultLocale: 'en', locales } }, null, 2),
    'utf-8',
  );
  await writeFile(path.join(componentDir, 'messages', 'en.json'), DEFAULT_CATALOG, 'utf-8');
  return componentDir;
}

describe('planFor', () => {
  it('no-ops, naming the declaration, when no pseudo-locale is declared', () => {
    const plan = planFor({ defaultLocale: 'en', locales: ['en', 'de'] });
    expect(plan.kind).toBe('no-op');
    expect(plan.kind === 'no-op' && plan.reason).toContain(MANIFEST_FILENAME);
    expect(plan.kind === 'no-op' && plan.reason).toContain('en, de');
  });

  it('generates for the declared pseudo-locale', () => {
    expect(planFor({ defaultLocale: 'en', locales: ['en', 'en-XA'] })).toEqual({
      kind: 'generate',
      pseudoLocale: 'en-XA',
      defaultLocale: 'en',
    });
  });

  it('recognizes the whole private-use region range, not just `en-XA`', () => {
    // The predicate is the template's own (`src/i18n/locale-choices.ts`), so a
    // project that generated `de-XA` is handled without an edit here. §1 bounds
    // what may be DECLARED; this decides what is RECOGNIZED.
    expect(planFor({ defaultLocale: 'de', locales: ['de', 'de-XA'] }).kind).toBe('generate');
  });
});

describe('readDeclaration', () => {
  it('walks up from the component to the project manifest', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    expect(await readDeclaration(componentDir)).toEqual({
      defaultLocale: 'en',
      locales: ['en', 'en-XA'],
    });
  });

  it('throws rather than defaulting when there is no manifest above it', async () => {
    const orphan = await mkdtemp(path.join(tmpdir(), 'gco-pseudo-orphan-'));
    created.push(orphan);
    // A manifest-shaped `{}` here would read as "no pseudo-locale declared" and
    // no-op forever, which is the failure this throw exists to prevent.
    await expect(readDeclaration(orphan)).rejects.toThrow(MANIFEST_FILENAME);
  });
});

describe('runPseudoCatalog — the three states', () => {
  it('NO-OPS with a named reason on a project declaring no pseudo-locale', async () => {
    const componentDir = await makeProject(['en']);
    const outcome = await runPseudoCatalog({ componentDir, check: true });

    expect(outcome.status).toBe('no-op');
    expect(isFailure(outcome)).toBe(false);
    expect(outcome.message).toContain('no-op:');
    expect(outcome.message).toContain('declares no pseudo-locale');
  });

  it('PASSES on a generated catalog', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    await runPseudoCatalog({ componentDir, check: false });

    const outcome = await runPseudoCatalog({ componentDir, check: true });
    expect(outcome.status).toBe('unchanged');
    expect(isFailure(outcome)).toBe(false);
  });

  it('FAILS on a hand-edited catalog, naming the remedy', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    await runPseudoCatalog({ componentDir, check: false });

    const target = path.join(componentDir, 'messages', 'en-XA.json');
    const generated = JSON.parse(await readFile(target, 'utf-8')) as Record<string, string>;
    // A hand-edit that KEEPS the key set — the edit `catalog-parity` cannot see,
    // which is why this check compares bytes rather than keys.
    generated['home.tagline'] = 'Hand-written translation';
    await writeFile(target, `${JSON.stringify(generated, null, 2)}\n`, 'utf-8');

    const outcome = await runPseudoCatalog({ componentDir, check: true });
    expect(outcome.status).toBe('drifted');
    expect(isFailure(outcome)).toBe(true);
    expect(outcome.message).toContain(REGENERATE_COMMAND);
  });

  it('FAILS when the catalog is missing entirely', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    const outcome = await runPseudoCatalog({ componentDir, check: true });
    expect(outcome.status).toBe('missing');
    expect(isFailure(outcome)).toBe(true);
    expect(outcome.message).toContain(REGENERATE_COMMAND);
  });
});

describe('runPseudoCatalog — what it writes', () => {
  it('writes exactly what the shared transform produces from the default catalog', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    await runPseudoCatalog({ componentDir, check: false });

    expect(await readFile(path.join(componentDir, 'messages', 'en-XA.json'), 'utf-8')).toBe(
      pseudoLocalizeCatalogJson(DEFAULT_CATALOG),
    );
  });

  it('is a no-op on a second run — a written catalog does not drift from itself', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    await runPseudoCatalog({ componentDir, check: false });
    const first = await readFile(path.join(componentDir, 'messages', 'en-XA.json'), 'utf-8');

    // Regeneration re-reads the DEFAULT catalog, never its own output, so this
    // is stable despite the transform itself not being idempotent.
    await runPseudoCatalog({ componentDir, check: false });
    expect(await readFile(path.join(componentDir, 'messages', 'en-XA.json'), 'utf-8')).toBe(first);
  });
});

/**
 * The CLI, spawned. Everything here is unreachable from the module above.
 *
 * Run with `process.execPath` and no loader: Node strips TypeScript natively at
 * the version this project targets, which is also the version its CI and its
 * Docker image use. That keeps the spawn free of an assumption about where a
 * `tsx` binary sits, which differs between this project and the scaffolder that
 * ships this file.
 */
const CLI = path.resolve(import.meta.dirname, 'pseudo-catalog-cli.ts');

function runCli(
  componentDir: string,
  ...args: string[]
): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: componentDir,
    encoding: 'utf-8',
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

describe('pseudo-catalog-cli — the contract CI depends on', () => {
  it('exits 1 on a hand-edited catalog, on STDERR, naming the remedy', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    runCli(componentDir);

    const target = path.join(componentDir, 'messages', 'en-XA.json');
    const generated = JSON.parse(await readFile(target, 'utf-8')) as Record<string, string>;
    generated['home.tagline'] = 'Hand-written translation';
    await writeFile(target, `${JSON.stringify(generated, null, 2)}\n`, 'utf-8');

    const result = runCli(componentDir, '--check');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(REGENERATE_COMMAND);
    expect(result.stderr).toContain('i18n:pseudo:check:');
    // A failure on stdout is a failure a log reader scrolls past.
    expect(result.stdout).toBe('');
  });

  it('exits 1 when the catalog is missing', async () => {
    const result = runCli(await makeProject(['en', 'en-XA']), '--check');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(REGENERATE_COMMAND);
  });

  it('exits 0 on a generated catalog', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    runCli(componentDir);

    const result = runCli(componentDir, '--check');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('matches');
    expect(result.stderr).toBe('');
  });

  it('exits 0, on STDOUT, with the named no-op when no pseudo-locale is declared', async () => {
    const result = runCli(await makeProject(['en']), '--check');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('no-op:');
    expect(result.stdout).toContain('declares no pseudo-locale');
    expect(result.stderr).toBe('');
  });

  it('reads `--check`: without it the same drifted catalog is REPAIRED, not reported', async () => {
    const componentDir = await makeProject(['en', 'en-XA']);
    runCli(componentDir);
    const target = path.join(componentDir, 'messages', 'en-XA.json');
    const generated = await readFile(target, 'utf-8');
    await writeFile(target, '{}\n', 'utf-8');

    // The flag is the only thing separating a gate from a code generator. An
    // argv parse that ignored it would make `i18n:pseudo:check` silently REWRITE
    // the file it was asked to check, and pass.
    const result = runCli(componentDir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('i18n:pseudo:');
    expect(result.stdout).not.toContain('i18n:pseudo:check:');
    expect(await readFile(target, 'utf-8')).toBe(generated);

    // And the repaired file now passes the check — the two modes agree about
    // what the file should contain, which is what makes `pnpm i18n:pseudo` a
    // usable remedy for the failure `--check` reports.
    const checked = runCli(componentDir, '--check');
    expect(checked.status).toBe(0);
    expect(await readFile(target, 'utf-8')).toBe(generated);
  });

  it('resolves the component from the WORKING DIRECTORY, not from its own location', async () => {
    // `componentDir: process.cwd()`. Run from anywhere without a project above
    // it and the script must say so rather than silently checking the tree it
    // happens to live in — which, for the copy inside the scaffolder, is the
    // scaffolder's own repository.
    const orphan = await mkdtemp(path.join(tmpdir(), 'gco-pseudo-cwd-'));
    created.push(orphan);

    const result = runCli(orphan, '--check');
    // Exit 2, not 1: the script could not answer, which is not an answer of
    // "drifted".
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(MANIFEST_FILENAME);
    // The worded message, not a raw stack trace.
    expect(result.stderr).not.toContain('    at ');
  });
});
