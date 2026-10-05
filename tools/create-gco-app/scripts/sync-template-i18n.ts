#!/usr/bin/env tsx
/**
 * Write the root template's pseudo-locale catalogs and lock from its English.
 *
 * `templates/root/i18n/` holds `en.json` and `brief.md`, which a person writes, and `en-XA.json`, `ar-XB.json` and
 * `translate.lock`, which `gco-i18n translate` writes from them: the pseudo-locales by the transform, with no model
 * call. Those three are copied into every scaffold verbatim, so they are generated here, by the tool's own
 * `translate`, in a scratch product, never typed. `sync:template-i18n:check` is in `quality:local` and
 * `sync-template-i18n.unit.test.ts` runs it on every pull request. It goes red on an `en.json` edit without a
 * re-run, and on a translated language that no longer agrees with its catalog, the lock or English (below).
 *
 * The pseudo-locales' part of the lock is rebuilt: their entries, and their catalogs' hashes. Of the committed lock
 * only the translated languages are carried over as they stand: the entries, signals and `i18n/<tag>.json` hashes
 * `gco-i18n lock import` merged in (phase-12-drill.md step 10). Nothing else is: every other file hash is `sync`'s,
 * of a file a scaffold's own `sync` writes for its own components, and a go-ahead ledger is one product's spend.
 *
 * No model is called here, so a translated language cannot be repaired here, only checked. `--check` holds every
 * translated language in the committed lock to what `gco-i18n check` asks of a product: the registry has it, its
 * catalog is there with exactly English's keys, the catalog and each value match the hashes the lock records, each
 * entry was written for the English as it stands, a `translate: false` key is a copy of the English, and its
 * signals are under the qualification threshold. A catalog with no lock entries, a ledger, and a hash of any other
 * file are refused too. Writing refuses a language whose catalog is gone or which the registry no longer has,
 * since it would otherwise carry its entries along.
 *
 * `translate` is not in `@galanov-and-co/i18n-cli`'s exports, so it is imported from the tool's source in this
 * repository, by a path the type checker does not follow. The client it gets throws on any call: a pseudo-locale
 * needs none, and a call would mean a run that spends.
 *
 * Usage:
 *   tsx scripts/sync-template-i18n.ts            # write the files
 *   tsx scripts/sync-template-i18n.ts --check    # exit 1 when one is stale
 */

import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  catalogHash,
  catalogPath,
  emptyLock,
  formatReport,
  overThreshold,
  parseLock,
  preflight,
  readProduct,
  serializeLock,
  sourceHash,
  sync,
  valueHash,
} from '@galanov-and-co/i18n-cli';
import type { Lock } from '@galanov-and-co/i18n-cli';

/** `tools/create-gco-app`. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The template's catalog directory, relative to the package. */
export const TEMPLATE_I18N = 'templates/root/i18n';

/** What a person writes, and what this script writes from it. */
export const AUTHORED = ['en.json', 'brief.md'] as const;
export const GENERATED = ['en-XA.json', 'ar-XB.json', 'translate.lock'] as const;

const PSEUDO_LOCALES = ['en-XA', 'ar-XB'];

/** The scaffold default's spec block, as `create` writes it. */
const SPEC = { name: 'template', org: 'template', domain: 'example.com', i18n: { defaultLocale: 'en', maxTier: 1 }, components: [] };

const LOCK = 'translate.lock';
const RELATIVE_LOCK = `${TEMPLATE_I18N}/${LOCK}`;

type Source = Parameters<typeof sourceHash>[0];
type Catalog = Parameters<typeof catalogHash>[0];

const isPseudo = (tag: string): boolean => PSEUDO_LOCALES.includes(tag);

/** The committed lock, or an empty one where there is none yet. */
function readCommittedLock(i18nDir: string): Lock {
  const file = path.join(i18nDir, LOCK);
  if (!existsSync(file)) return emptyLock();
  try {
    return parseLock(readFileSync(file, 'utf8'), RELATIVE_LOCK);
  } catch (error) {
    throw new Error(
      `${(error as Error).message}. Resolve the conflict in it, or restore it from the last commit that had it ` +
        `(git checkout <commit> -- tools/create-gco-app/${RELATIVE_LOCK}), then run pnpm sync:template-i18n. ` +
        'Deleting it loses every translated language: their entries come back only through gco-i18n lock import ' +
        'from a translation scaffold (phase-12-drill.md "Template catalogs").',
    );
  }
}

/** The tags the template holds as translated languages: in the lock, or as a catalog file. */
/** The `i18n/*.json` files that are no translated catalog: the source, and the sets a product's `sync` resolves. */
const NOT_A_LANGUAGE: ReadonlySet<string> = new Set(['en', 'resolved-sets']);

function translatedTags(i18nDir: string, lock: Lock): string[] {
  const onDisk = readdirSync(i18nDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter((tag) => !NOT_A_LANGUAGE.has(tag));
  const inFiles = Object.keys(lock.files)
    .map((file) => /^i18n\/([^/]+)\.json$/.exec(file)?.[1])
    .filter((tag): tag is string => tag !== undefined && !NOT_A_LANGUAGE.has(tag));
  return [...new Set([...Object.keys(lock.entries), ...Object.keys(lock.languages), ...inFiles, ...onDisk])].filter((tag) => !isPseudo(tag)).sort();
}

/** Every language the registry this package resolves lets a product ship, at the widest tier. */
function registryLanguages(i18nDir: string): ReadonlySet<string> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-set-'));
  try {
    mkdirSync(path.join(scratch, 'i18n'));
    for (const file of AUTHORED) writeFileSync(path.join(scratch, 'i18n', file), readFileSync(path.join(i18nDir, file)));
    writeFileSync(path.join(scratch, '.gco.spec.json'), `${JSON.stringify({ ...SPEC, i18n: { ...SPEC.i18n, maxTier: 3 } }, null, 2)}\n`);
    const { problems, ready } = preflight(readProduct(scratch), 'sync');
    if (ready === undefined) throw new Error(formatReport(problems, 'the registry languages were not read'));
    return new Set(ready.languages);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const REMOVE = (tag: string): string =>
  `remove entries.${tag}, languages.${tag} and files["i18n/${tag}.json"] from ${RELATIVE_LOCK}, and ${TEMPLATE_I18N}/${tag}.json`;
const RETRANSLATE = 'translate it again in a translation scaffold and import it (phase-12-drill.md "Template catalogs")';

/** What a write would otherwise carry along silently: a language the registry dropped, or one with no catalog. */
function uncarriable(i18nDir: string, lock: Lock, registry: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const tag of translatedTags(i18nDir, lock)) {
    if (!registry.has(tag)) problems.push(`${tag}: not a language the registry lets a product ship (excluded or removed): ${REMOVE(tag)}.`);
    else if (!existsSync(path.join(i18nDir, `${tag}.json`))) {
      problems.push(`${tag}: ${RELATIVE_LOCK} holds it and ${TEMPLATE_I18N}/${tag}.json is missing: restore the catalog, or ${REMOVE(tag)}.`);
    }
  }
  return problems;
}

/** One translated language held to its catalog, the lock and English. */
function languageProblems(tag: string, i18nDir: string, lock: Lock, en: Record<string, Source>): string[] {
  const entries = lock.entries[tag];
  const file = `${TEMPLATE_I18N}/${tag}.json`;
  if (entries === undefined || Object.keys(entries).length === 0) {
    return [`${tag}: ${file} has no entries in ${RELATIVE_LOCK}: import it with gco-i18n lock import, or delete the catalog.`];
  }
  let catalog: Catalog;
  try {
    catalog = JSON.parse(readFileSync(path.join(i18nDir, `${tag}.json`), 'utf8')) as Catalog;
  } catch (error) {
    return [`${tag}: ${file} is not JSON (${(error as Error).message}): restore it.`];
  }
  const problems: string[] = [];
  const add = (problem: string, fix: string): void => void problems.push(`${tag}: ${problem}: ${fix}.`);
  const keys = Object.keys(en);
  const missing = keys.filter((key) => !Object.hasOwn(catalog, key));
  const extra = Object.keys(catalog).filter((key) => !Object.hasOwn(en, key));
  if (missing.length > 0) add(`${file} lacks ${missing.length} English key(s) (${missing.slice(0, 3).join(', ')})`, RETRANSLATE);
  if (extra.length > 0) add(`${file} holds ${extra.length} key(s) English does not have (${extra.slice(0, 3).join(', ')})`, RETRANSLATE);
  const orphans = Object.keys(entries).filter((key) => !Object.hasOwn(en, key));
  if (orphans.length > 0) add(`${RELATIVE_LOCK} holds ${orphans.length} entry(ies) for keys English does not have (${orphans.slice(0, 3).join(', ')})`, RETRANSLATE);
  if (lock.files[catalogPath(tag)] !== catalogHash(catalog, entries)) {
    add(`${file} is not the catalog ${RELATIVE_LOCK} records (its file hash differs)`, 'restore the catalog; it is never edited by hand');
  }
  for (const key of keys) {
    const value = catalog[key];
    if (value === undefined) continue;
    const message = typeof value === 'string' ? value : value.message;
    const english = en[key]!;
    const entry = entries[key];
    if (entry === undefined) add(`${key} has no entry in ${RELATIVE_LOCK}`, RETRANSLATE);
    else {
      if (entry.value !== valueHash(message)) add(`${key} is not the value ${RELATIVE_LOCK} records`, 'restore the catalog; it is never edited by hand');
      if (entry.source !== sourceHash(english)) add(`${key} was written for another English message, context or limit`, RETRANSLATE);
      if ((english as { translate?: unknown }).translate === false && (entry.kind !== 'copy' || message !== english.message)) {
        add(`${key} is "translate": false in en.json and is not a copy of the English`, RETRANSLATE);
      }
    }
  }
  const record = lock.languages[tag];
  const over = record === undefined ? undefined : overThreshold(record);
  if (over !== undefined) add(`over the qualification threshold (${over.slice(0, 120)})`, `a template ships no such language: ${REMOVE(tag)}`);
  return problems;
}

/**
 * Everything `--check` refuses in the committed lock and the translated catalogs beside it; empty when all agree.
 * The pseudo-locales are `staleTemplateI18n`'s.
 */
export function templateLockProblems(i18nDir: string): string[] {
  const lock = readCommittedLock(i18nDir);
  const en = JSON.parse(readFileSync(path.join(i18nDir, 'en.json'), 'utf8')) as Record<string, Source>;
  const registry = registryLanguages(i18nDir);
  const problems = uncarriable(i18nDir, lock, registry);
  const refused = new Set(problems.map((problem) => problem.slice(0, problem.indexOf(':'))));
  for (const tag of translatedTags(i18nDir, lock)) {
    if (!refused.has(tag)) problems.push(...languageProblems(tag, i18nDir, lock, en));
  }
  const ledger = Object.keys(lock.ledger);
  if (ledger.length > 0) {
    problems.push(`${RELATIVE_LOCK} holds a go-ahead ledger (${ledger.join(', ')}), which would ship into every scaffold: run pnpm sync:template-i18n, which drops it.`);
  }
  const foreign = Object.keys(lock.files).filter((file) => {
    const tag = /^i18n\/([^/]+)\.json$/.exec(file)?.[1];
    return tag === undefined || NOT_A_LANGUAGE.has(tag);
  });
  if (foreign.length > 0) {
    problems.push(`${RELATIVE_LOCK} holds the hash of ${foreign.length} file(s) the template does not carry (${foreign.slice(0, 3).join(', ')}): run pnpm sync:template-i18n, which drops them.`);
  }
  return problems;
}

type Translate = (
  root: string,
  options: { client: unknown; cells: unknown; only: readonly string[] },
) => Promise<{ problems: readonly unknown[]; calls: number }>;

/** The tool's `translate`, from its source beside this package. */
async function loadTranslate(): Promise<Translate> {
  const source = path.resolve(PACKAGE_ROOT, '../i18n-cli/src/translate/run.ts');
  const module = (await import(pathToFileURL(source).href)) as { translate: Translate };
  return module.translate;
}

/** The generated files' contents, by name, for the authored files in `i18nDir`. */
export async function generateTemplateI18n(i18nDir: string): Promise<Record<string, string>> {
  const committed = readCommittedLock(i18nDir);
  const refused = uncarriable(i18nDir, committed, registryLanguages(i18nDir));
  if (refused.length > 0) throw new Error(`${TEMPLATE_I18N}: nothing was written.\n${refused.join('\n')}`);
  const scratch = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-'));
  try {
    mkdirSync(path.join(scratch, 'i18n'));
    for (const file of AUTHORED) writeFileSync(path.join(scratch, 'i18n', file), readFileSync(path.join(i18nDir, file)));
    writeFileSync(path.join(scratch, '.gco.spec.json'), `${JSON.stringify(SPEC, null, 2)}\n`);

    const product = readProduct(scratch);
    const { problems, ready } = preflight(product, 'sync');
    if (ready === undefined) throw new Error(formatReport(problems, 'nothing was generated'));
    sync(product, ready);

    const cell = { row: 'none', provider: 'claude', model: 'none', effort: 'high' };
    const refuse = (): never => {
      throw new Error('a pseudo-locale needs no model call, and this run asked for one');
    };
    const client = { loggedIn: refuse, translate: refuse, review: refuse };
    const translate = await loadTranslate();
    const result = await translate(scratch, { client, cells: { translator: cell, reviewer: cell }, only: PSEUDO_LOCALES });
    if (result.problems.length > 0 || result.calls !== 0) {
      throw new Error(`translate refused or called a model: ${JSON.stringify(result)}`);
    }

    const out: Record<string, string> = {};
    for (const file of GENERATED) out[file] = readFileSync(path.join(scratch, 'i18n', file), 'utf8');
    const lock = parseLock(out['translate.lock']!, 'translate.lock');
    const catalogs = PSEUDO_LOCALES.map((tag) => `i18n/${tag}.json`);
    for (const file of Object.keys(lock.files)) if (!catalogs.includes(file)) delete lock.files[file];
    // Carry over the translated languages lock import merged in, and nothing else: no other file's hash, no ledger.
    for (const [tag, entries] of Object.entries(committed.entries)) if (!isPseudo(tag)) lock.entries[tag] = entries;
    for (const [tag, record] of Object.entries(committed.languages)) if (!isPseudo(tag)) lock.languages[tag] = record;
    for (const tag of Object.keys(committed.entries)) {
      const hash = committed.files[catalogPath(tag)];
      if (!isPseudo(tag) && hash !== undefined) lock.files[catalogPath(tag)] = hash;
    }
    out['translate.lock'] = serializeLock(lock);
    return out;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The generated files that differ from what `i18nDir` holds. */
export async function staleTemplateI18n(i18nDir: string): Promise<string[]> {
  const expected = await generateTemplateI18n(i18nDir);
  return GENERATED.filter((file) => {
    const at = path.join(i18nDir, file);
    return !existsSync(at) || readFileSync(at, 'utf8') !== expected[file];
  });
}

/** What `--check` reports: the translated languages' problems, then the generated files that are stale. */
export async function checkTemplateI18n(i18nDir: string): Promise<string[]> {
  const problems = templateLockProblems(i18nDir);
  // A write refuses what `uncarriable` names, so there is nothing to compare until those are gone.
  if (uncarriable(i18nDir, readCommittedLock(i18nDir), registryLanguages(i18nDir)).length > 0) return problems;
  const stale = await staleTemplateI18n(i18nDir);
  if (stale.length > 0) problems.push(`${TEMPLATE_I18N}: stale ${stale.join(', ')}; run pnpm sync:template-i18n`);
  return problems;
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const i18nDir = path.join(PACKAGE_ROOT, TEMPLATE_I18N);
  if (check) {
    const problems = await checkTemplateI18n(i18nDir);
    if (problems.length > 0) {
      console.error(problems.join('\n'));
      process.exit(1);
    }
    const translated = translatedTags(i18nDir, readCommittedLock(i18nDir)).length;
    console.log(
      `${TEMPLATE_I18N}: the pseudo-locale catalogs and their part of the lock are what en.json generates; ` +
        `${translated} translated language(s) agree with their catalogs, the lock, en.json and the registry.`,
    );
    return;
  }
  const files = await generateTemplateI18n(i18nDir);
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(i18nDir, file), content);
  console.log(`${TEMPLATE_I18N}: wrote ${Object.keys(files).join(', ')}.`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
