/**
 * The pseudo-filled fixture: a scaffold whose every shipped language holds every key, the missing ones written by
 * this checkout's `gco-i18n` translate run on its fake client, which calls no model.
 *
 * A fresh scaffold holds the template's translated catalog for every language it ships, so on one this run writes
 * nothing. It has work wherever a key lacks a current translation: a fixture added keys to
 * `i18n/en.json`, a row changed an English message, or a row emptied the catalogs. There `gco-i18n check` fails
 * (the `i18n-check` pre-commit hook refuses the commit) and the static build, where `t` throws on a missing key,
 * fails too. A row that needs either green fills the catalogs first, over the scaffold's own unmodified language
 * set: narrowing the spec instead would remove what scope shrink and the build compare.
 */
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { emptyLock, preflight, readLock, readProduct, writeLock } from '@galanov-and-co/i18n-cli';

import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

/** What the fake translate run reported: model calls (the fake's) and catalogs written. */
export interface PseudoFillSummary {
  readonly calls: number;
  readonly written: number;
}

/**
 * Every language `projectRoot` ships besides English, pseudo-locales included: the set the tool's own preflight
 * resolves from the spec, which is each component's languages, or the spec's where the product has no component.
 * The catalogs and the lock are left out of that preflight: it refuses a tree with a catalog edited by hand, and
 * such a tree is what the callers here ask about.
 */
function shippedLanguages(projectRoot: string): string[] {
  const product = { ...readProduct(projectRoot), catalogs: new Map<string, never>(), lock: emptyLock() };
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(`${projectRoot} does not pass the i18n preflight: ${JSON.stringify(problems)}`);
  return ready.languages.filter((tag) => tag !== 'en').sort();
}

/** The text of a catalog value: the string, or a `{ message }` object's message. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  const message = (value as { message?: unknown } | null)?.message;
  return typeof message === 'string' ? message : '';
}

/**
 * Each shipped language whose catalog holds no text for a key of `i18n/en.json`, as `<tag>: <n> of <m> keys`, `n`
 * the keys that do hold text. Whether a value is current for its English is `gco-i18n check`'s to say, not this.
 */
export async function unfilledLanguages(projectRoot: string): Promise<string[]> {
  const read = async (name: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(path.join(projectRoot, 'i18n', name), 'utf-8')) as Record<string, unknown>;
  const keys = Object.keys(await read('en.json'));
  const unfilled: string[] = [];
  for (const tag of shippedLanguages(projectRoot)) {
    let catalog: Record<string, unknown> = {};
    try {
      catalog = await read(`${tag}.json`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const held = keys.filter((key) => textOf(catalog[key]).trim() !== '').length;
    if (held < keys.length) unfilled.push(`${tag}: ${held} of ${keys.length} keys`);
  }
  return unfilled;
}

const PSEUDO_LOCALES = ['en-XA', 'ar-XB'];

/**
 * Takes every translation out of `projectRoot`: each shipped language's catalog becomes `{}` and the lock loses its
 * entries, signals and catalog hash, which is a language nobody has translated yet (the next `sync` writes its
 * copies of the `translate: false` texts). The pseudo-locales stay: `translate` writes them without a model. Returns
 * the languages emptied.
 */
export async function emptyTranslations(projectRoot: string): Promise<string[]> {
  const tags = shippedLanguages(projectRoot).filter((tag) => !PSEUDO_LOCALES.includes(tag));
  const lockFile = path.join(projectRoot, 'i18n', 'translate.lock');
  const lock = readLock(lockFile);
  for (const tag of tags) {
    await writeFile(path.join(projectRoot, 'i18n', `${tag}.json`), '{}\n', 'utf-8');
    delete lock.entries[tag];
    delete lock.languages[tag];
    delete lock.files[`i18n/${tag}.json`];
  }
  writeLock(lockFile, lock);
  return tags;
}

/**
 * Fills every language's missing keys under `projectRoot/i18n/`. The run's script is written to `scratchDir`
 * (outside the project, so it never lands in a commit) and removed after. Throws on a run problem, and when a
 * shipped language still lacks a key after it. A run that wrote nothing is no failure: the tree was full already.
 * A caller that needs the run to have translated asserts `calls` itself.
 */
export async function pseudoFill(projectRoot: string, scratchDir: string): Promise<PseudoFillSummary> {
  const source = path.join(DEVKIT_ROOT, 'tools', 'i18n-cli', 'src', 'translate');
  const script = path.join(scratchDir, `pseudo-fill-${process.pid}-${Date.now()}.mts`);
  await writeFile(
    script,
    [
      `import { translate } from ${JSON.stringify(path.join(source, 'run.ts'))};`,
      `import { fakeClient } from ${JSON.stringify(path.join(source, 'client.ts'))};`,
      "const cell = { row: 'default', provider: 'claude', model: 'fake', effort: 'high' } as const;",
      `const result = await translate(${JSON.stringify(projectRoot)}, { client: fakeClient(), cells: { translator: cell, reviewer: cell } });`,
      'if (result.problems.length > 0) throw new Error(JSON.stringify(result.problems));',
      'console.log(JSON.stringify({ calls: result.calls, written: result.written.length }));',
    ].join('\n'),
    'utf-8',
  );
  try {
    const tsx = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');
    const result = await runCommand(tsx, [script], { cwd: projectRoot, timeout: 5 * 60_000 });
    if (result.exitCode !== 0) {
      throw new Error(`the fake translate run failed:\n${result.output.slice(-3000)}`);
    }
    const summary = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as PseudoFillSummary;
    const unfilled = await unfilledLanguages(projectRoot);
    if (unfilled.length > 0) {
      throw new Error(
        `the fake translate run left ${unfilled.length} shipped language(s) short of a key: ` +
          `${unfilled.slice(0, 10).join('; ')}\n${result.output.slice(-3000)}`,
      );
    }
    return summary;
  } finally {
    await rm(script, { force: true });
  }
}
