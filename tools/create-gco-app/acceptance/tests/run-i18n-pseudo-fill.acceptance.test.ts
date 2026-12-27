/**
 * run — a scaffold's shipped catalogs, the pseudo-filled fixture, and `gco-i18n check` over both.
 *
 * A fresh scaffold ships the template's translated catalog for every language of its set, and
 * every build/run row reads a tree `harness/pseudo-fill.ts` has been run over (in globalSetup for the shared scaffolds),
 * which writes whatever a fixture or a row left untranslated. These rows prove that a full tree is what `check`
 * passes, and that it does not hide what `check` exists to catch:
 *
 *  - positive: `check` passes on the full-multi-stack scaffold, which holds a non-empty catalog for every shipped
 *    language.
 *  - negative, each on a `withMutatedCopy` copy:
 *    (a) every translation taken out (`emptyTranslations`), the state a product is in for a language nobody has
 *        translated yet: red, naming every shipped language whose catalog is empty; the fake fill then turns the
 *        same copy green;
 *    (b) one translated key removed from `i18n/uk.json`, its lock entry dropped and the file's hash re-recorded the way
 *        translate records a catalog it wrote: red with the `missing` class, naming the key and `uk`. Without the
 *        re-record the check reports the hand edit instead, which is a different class;
 *    (c) `i18n/uk.json` deleted: refused, naming the file and the fix, `run gco-i18n sync`.
 */
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { readLock, recordCatalog, writeLock } from '@galanov-and-co/i18n-cli';
import { beforeAll, describe, expect, it } from 'vitest';

import { emptyTranslations, pseudoFill } from '../harness/pseudo-fill.js';

import {
  loadSharedScaffolds,
  requireTier,
  runCommand,
  SCAFFOLD_COPY_ALLOWANCE_MS,
  Tier,
  withMutatedCopy,
  type CommandResult,
  type GeneratedScaffold,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);

const DEFAULT_LOCALE = 'en';
const PROBE_LOCALE = 'uk';
const PROBE_CATALOG = `i18n/${PROBE_LOCALE}.json`;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `gco-i18n check` from the project's own install, not `pnpm exec`, which may install first. */
function check(projectDir: string): Promise<CommandResult> {
  return runCommand(path.join(projectDir, 'node_modules', '.bin', 'gco-i18n'), ['check'], {
    cwd: projectDir,
    timeout: 2 * 60_000,
  });
}

/** Every language a component ships, from `i18n/resolved-sets.json`, without the default. */
async function shippedLanguages(projectDir: string): Promise<string[]> {
  const sets = JSON.parse(await readFile(path.join(projectDir, 'i18n', 'resolved-sets.json'), 'utf-8')) as {
    components: Record<string, { shipped: string[] }>;
  };
  const tags = new Set(Object.values(sets.components).flatMap((c) => c.shipped));
  tags.delete(DEFAULT_LOCALE);
  return [...tags].sort();
}

/** The messages a catalog holds, or `undefined` when the file is absent. */
async function messageCount(projectDir: string, tag: string): Promise<number | undefined> {
  try {
    const text = await readFile(path.join(projectDir, 'i18n', `${tag}.json`), 'utf-8');
    return Object.keys(JSON.parse(text) as object).length;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

describe('run — shipped and pseudo-filled catalogs under gco-i18n check (full-multi-stack) [run]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
  });

  it.skipIf(gate.skip)(
    `check passes on the shared scaffold as shipped, every shipped language non-empty (${gate.reason}) [positive]`,
    async () => {
      const languages = await shippedLanguages(scaffold.projectDir);
      expect(languages).toContain(PROBE_LOCALE);
      for (const tag of languages) {
        expect(await messageCount(scaffold.projectDir, tag), `i18n/${tag}.json`).toBeGreaterThan(0);
      }
      const result = await check(scaffold.projectDir);
      console.log(`[run-i18n-pseudo-fill] check on the filled scaffold:\n${result.output}`);
      expect(result.exitCode, result.output.slice(-3000)).toBe(0);
    },
    5 * 60_000,
  );

  it.skipIf(gate.skip)(
    '(a) check FAILS on catalogs emptied of their translations, naming every language; the fake fill turns it green [negative]',
    async () => {
      const { result, unfilled, fill, refilled } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const emptied = await emptyTranslations(copy);
          const empty: string[] = [];
          for (const tag of await shippedLanguages(copy)) {
            if (!((await messageCount(copy, tag)) ?? 0)) empty.push(tag);
          }
          expect(empty).toEqual(emptied);
          const red = await check(copy);
          const filled = await pseudoFill(copy, path.dirname(copy));
          return { result: red, unfilled: empty, fill: filled, refilled: await check(copy) };
        },
        { label: 'i18n-unfilled' },
      );
      console.log(`[run-i18n-pseudo-fill] (a) check on the emptied catalogs:\n${result.output}`);
      expect(unfilled, 'the emptied tree has no empty catalog to report').toContain(PROBE_LOCALE);
      expect(result.exitCode, result.output.slice(-3000)).not.toBe(0);
      const unnamed = unfilled.filter((tag) => !result.output.includes(`i18n/${tag}.json`));
      expect(unnamed, `languages the check did not name:\n${result.output.slice(-3000)}`).toEqual([]);
      expect(fill.calls, 'the fake translate run called no model').toBeGreaterThan(0);
      expect(fill.written).toBeGreaterThanOrEqual(unfilled.length);
      expect(refilled.exitCode, refilled.output.slice(-3000)).toBe(0);
    },
    // 5 min for the work in the copy, and the full-multi-stack copy on top of it.
    5 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS,
  );

  it.skipIf(gate.skip)(
    `(b) check FAILS with the missing class on a key removed from ${PROBE_CATALOG} [negative]`,
    async () => {
      const { result, key } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const file = path.join(copy, PROBE_CATALOG);
          const filled = JSON.parse(await readFile(file, 'utf-8')) as Parameters<typeof recordCatalog>[2];
          const english = JSON.parse(await readFile(path.join(copy, 'i18n', 'en.json'), 'utf-8')) as Record<string, { translate?: boolean }>;
          // A key a model writes: `sync` writes the copy of a `translate: false` text, so its fix is another one.
          const removed = Object.keys(filled)
            .sort()
            .find((key) => english[key]?.translate !== false);
          if (removed === undefined) throw new Error(`${PROBE_CATALOG} holds no key to remove`);
          const catalog = Object.fromEntries(Object.entries(filled).filter(([k]) => k !== removed));
          await writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');
          const lockFile = path.join(copy, 'i18n', 'translate.lock');
          const lock = readLock(lockFile);
          const entries = lock.entries[PROBE_LOCALE];
          if (entries !== undefined) delete entries[removed];
          recordCatalog(lock, PROBE_LOCALE, catalog);
          writeLock(lockFile, lock);
          return { result: await check(copy), key: removed };
        },
        { label: 'i18n-missing-key' },
      );
      console.log(`[run-i18n-pseudo-fill] (b) check after removing ${key}:\n${result.output}`);
      expect(result.exitCode, result.output.slice(-3000)).not.toBe(0);
      // The report heads each problem with its file and key, then the class and the fix on their own lines.
      expect(result.output).toMatch(
        new RegExp(`${escapeRegExp(PROBE_CATALOG)} +${escapeRegExp(key)}\\n +missing\\.\\n +fix: run gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n>\\.`),
      );
      // The lock was re-recorded, so the Owned row must stay silent. The report puts the file and the problem on
      // separate lines, so the negative matches the problem text alone, in any of the tool's spellings.
      expect(result.output).not.toMatch(/edited by hand/);
    },
    // 5 min for the work in the copy, and the full-multi-stack copy on top of it.
    5 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS,
  );

  it.skipIf(gate.skip)(
    `(c) check is REFUSED with ${PROBE_CATALOG} deleted, naming the file and the sync fix [negative]`,
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await rm(path.join(copy, PROBE_CATALOG));
          const left = await readdir(path.join(copy, 'i18n'));
          if (left.includes(`${PROBE_LOCALE}.json`)) throw new Error(`${PROBE_CATALOG} survived its deletion`);
          return check(copy);
        },
        { label: 'i18n-deleted-catalog' },
      );
      console.log(`[run-i18n-pseudo-fill] (c) check with ${PROBE_CATALOG} deleted:\n${result.output}`);
      expect(result.exitCode, result.output.slice(-3000)).not.toBe(0);
      expect(result.output).toMatch(
        new RegExp(`${escapeRegExp(PROBE_CATALOG)}\\n +missing\\.\\n +fix: run gco-i18n sync\\.`),
      );
    },
    // 5 min for the work in the copy, and the full-multi-stack copy on top of it.
    5 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS,
  );
});
