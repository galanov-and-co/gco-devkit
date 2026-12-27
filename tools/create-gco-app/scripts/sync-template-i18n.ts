#!/usr/bin/env tsx
/**
 * Write the root template's pseudo-locale catalogs and lock from its English.
 *
 * `templates/root/i18n/` holds `en.json` and `brief.md`, which a person writes; a translated catalog `<tag>.json` for
 * every other language of the registry, copied in from a translation scaffold (below); and `en-XA.json`, `ar-XB.json`
 * and `translate.lock`, which `gco-i18n translate` writes: the pseudo-locales by the transform, with no model call.
 * A scaffold gets the two pseudo-locale catalogs as they stand, and the lock less the records of the languages it
 * does not ship (`create` drops those with their catalogs), so they are generated here, by the tool's own
 * `translate`, in a scratch product, never typed. `sync:template-i18n:check` is in `quality:local`, and
 * `sync-template-i18n.unit.test.ts` holds the committed template to the same check on every pull request. It goes
 * red on an `en.json` edit without a re-run, and on a translated language `gco-i18n check` would refuse (below).
 *
 * The pseudo-locales' part of the lock is rebuilt: their entries, and their catalogs' hashes. Of the committed lock
 * only the translated languages are carried over as they stand: the entries, signals and `i18n/<tag>.json` hashes
 * `gco-i18n lock import` merged in. Nothing else is: every other file hash is `sync`'s,
 * of a file a scaffold's own `sync` writes for its own components, and a go-ahead ledger is one product's spend.
 *
 * No model is called here, so a translated language cannot be repaired here, only checked. `--check` makes a scratch
 * product of the template directory, shipping exactly the languages the template holds, and runs the tool's own
 * `sync` and `check` on it: whatever `gco-i18n check` refuses in a product, it refuses in the template. Four things
 * are held here because the tool does not own them: a language the registry no longer has or whose catalog is gone,
 * which a write refuses too, since it would otherwise carry its entries along; a translated catalog whose recorded
 * file hash is missing or is not the catalog's (`check` holds a catalog's values to its entries and never compares
 * that hash, so it refuses neither); a value marked `"manual": true`, the one hand edit the tool
 * accepts in a product and a template never ships; and a go-ahead ledger or the hash of any other file, neither of
 * which belongs in a scaffold.
 *
 * `translate` is not in `@galanov-and-co/i18n-cli`'s exports, so it is imported from the tool's source in this
 * repository, by a path the type checker does not follow. The client it gets throws on any call: a pseudo-locale
 * needs none, and a call would mean a run that spends.
 *
 * Usage:
 *   tsx scripts/sync-template-i18n.ts            # write the files
 *   tsx scripts/sync-template-i18n.ts --check    # exit 1 when one is stale
 */

import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { catalogHash, catalogPath, check, emptyLock, formatReport, parseLock, preflight, readProduct, serializeLock, sync } from '@galanov-and-co/i18n-cli';
import type { Lock, Problem } from '@galanov-and-co/i18n-cli';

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

type Catalog = Parameters<typeof catalogHash>[0];

const isPseudo = (tag: string): boolean => PSEUDO_LOCALES.includes(tag);

/** Every language the registry this package resolves has, at any tier. */
const REGISTRY: ReadonlySet<string> = new Set(LANGUAGES.map((language) => language.code));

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
        'from a translation scaffold.',
    );
  }
}

/** The `i18n/*.json` files that are no translated catalog: the source, and the sets a product's `sync` resolves. */
const NOT_A_LANGUAGE: ReadonlySet<string> = new Set(['en', 'resolved-sets']);

/** The language of a lock `files` path that is a translated or pseudo-locale catalog's. */
const catalogTag = (file: string): string | undefined => {
  const tag = /^i18n\/([^/]+)\.json$/.exec(file)?.[1];
  return tag === undefined || NOT_A_LANGUAGE.has(tag) ? undefined : tag;
};

/** The tags the template holds as translated languages: in the lock, or as a catalog file. */
function translatedTags(i18nDir: string, lock: Lock): string[] {
  const onDisk = readdirSync(i18nDir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.slice(0, -'.json'.length))
    .filter((tag) => !NOT_A_LANGUAGE.has(tag));
  const inFiles = Object.keys(lock.files)
    .map(catalogTag)
    .filter((tag): tag is string => tag !== undefined);
  return [...new Set([...Object.keys(lock.entries), ...Object.keys(lock.languages), ...inFiles, ...onDisk])].filter((tag) => !isPseudo(tag)).sort();
}

/** A language a write would otherwise carry along silently. */
interface Refused {
  readonly tag: string;
  /** The registry dropped or excluded it, or the lock holds it and its catalog is gone. */
  readonly reason: 'unregistered' | 'no-catalog';
}

function uncarriable(i18nDir: string, lock: Lock): Refused[] {
  return translatedTags(i18nDir, lock).flatMap((tag): Refused[] => {
    if (!REGISTRY.has(tag)) return [{ tag, reason: 'unregistered' }];
    return existsSync(path.join(i18nDir, `${tag}.json`)) ? [] : [{ tag, reason: 'no-catalog' }];
  });
}

function refusal({ tag, reason }: Refused): string {
  const remove = `remove entries.${tag}, languages.${tag} and files["i18n/${tag}.json"] from ${RELATIVE_LOCK}, and ${TEMPLATE_I18N}/${tag}.json`;
  return reason === 'unregistered'
    ? `${tag}: not a language the registry has (excluded or removed): ${remove}.`
    : `${tag}: ${RELATIVE_LOCK} holds it and ${TEMPLATE_I18N}/${tag}.json is missing: restore the catalog, or ${remove}.`;
}

/**
 * The catalog file of `tag` as the object of values it is, or `undefined` where it is none: not JSON, or JSON whose
 * top level is not a plain object (`null`, an array, a number, a string). This script says nothing of such a file:
 * the tool's preflight reports it, naming the file.
 */
function catalogObject(i18nDir: string, tag: string): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.join(i18nDir, `${tag}.json`), 'utf8'));
  } catch {
    return undefined;
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
}

/**
 * The translated catalogs holding a value marked `"manual": true`, each with why: the tool accepts one in a product,
 * and a template ships no hand-edited value. Each is reported here and left out of the product the tool reads. A
 * catalog that is no catalog (`catalogObject`), or that holds a value that is no message, is not judged here: the
 * tool's preflight reports it, naming the file, and the tool's `check` judges no language until it is repaired.
 */
function handEdited(i18nDir: string, tags: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const tag of tags) {
    const catalog = catalogObject(i18nDir, tag);
    if (catalog === undefined) continue;
    const manual = Object.entries(catalog).filter(([, value]) => typeof value === 'object' && value !== null && (value as { manual?: unknown }).manual === true);
    const keys = manual
      .slice(0, 3)
      .map(([key]) => key)
      .join(', ');
    if (manual.length > 0) found.set(tag, `holds ${manual.length} value(s) marked "manual": true (${keys}), and a template ships no hand-edited value`);
  }
  return found;
}

/**
 * What the tool's own `check` finds in the template as a product that ships exactly the languages it holds:
 * `maxTier: 3` with every other registry language omitted. `sync` runs first, in the scratch copy, for the outputs a
 * product commits and the template does not. A language in `out` is left out: the registry cannot ship it, or its
 * catalog holds a hand-edited value. A catalog that is no catalog stops the run at the preflight, whose report is
 * then all there is: `check` has judged no language, the sound ones included.
 */
function toolProblems(i18nDir: string, lock: Lock, out: ReadonlySet<string>): readonly Problem[] {
  const scratch = mkdtempSync(path.join(tmpdir(), 'cga-template-i18n-check-'));
  try {
    const held = translatedTags(i18nDir, lock).filter((tag) => !out.has(tag));
    // The lock goes as it stands.
    cpSync(i18nDir, path.join(scratch, 'i18n'), { recursive: true, filter: (file) => file === i18nDir || !out.has(path.basename(file, '.json')) });
    const omit = [...REGISTRY].filter((tag) => tag !== SPEC.i18n.defaultLocale && !held.includes(tag));
    writeFileSync(path.join(scratch, '.gco.spec.json'), `${JSON.stringify({ ...SPEC, i18n: { ...SPEC.i18n, maxTier: 3, omit } }, null, 2)}\n`);
    const product = readProduct(scratch);
    const { problems, ready } = preflight(product, 'sync');
    if (ready === undefined) return problems;
    sync(product, ready);
    // `sync` repairs a copy that is not the English, so the translated languages are judged as the template holds them.
    const lockFile = path.join(scratch, `i18n/${LOCK}`);
    const synced = parseLock(readFileSync(lockFile, 'utf8'), `i18n/${LOCK}`);
    for (const tag of held) {
      cpSync(path.join(i18nDir, `${tag}.json`), path.join(scratch, catalogPath(tag)));
      if (lock.entries[tag] !== undefined) synced.entries[tag] = lock.entries[tag];
      else delete synced.entries[tag];
    }
    writeFileSync(lockFile, serializeLock(synced));
    return check(readProduct(scratch));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A translated catalog whose recorded file hash is missing or not its own. */
function hashProblems(i18nDir: string, lock: Lock, tags: readonly string[]): string[] {
  return tags.flatMap((tag) => {
    const recorded = lock.files[catalogPath(tag)];
    if (lock.entries[tag] === undefined) return [];
    const catalog = catalogObject(i18nDir, tag);
    // No catalog to hash: the tool's preflight has reported the file.
    if (catalog === undefined) return [];
    let actual: string;
    try {
      actual = catalogHash(catalog as Catalog, lock.entries[tag]);
    } catch {
      // A value that is no message cannot be hashed: the tool's preflight has reported it, by file and key.
      return [];
    }
    if (recorded === actual) return [];
    const what = recorded === undefined ? 'records no file hash for it' : 'records another file hash for it';
    return [`${tag}: ${RELATIVE_LOCK} ${what}: restore ${TEMPLATE_I18N}/${tag}.json and the lock; neither is edited by hand.`];
  });
}

/** What a write leaves out of the committed lock, in words: empty when it carries everything. */
function dropped(committed: Lock, written: Lock): string[] {
  const out: string[] = [];
  const ledger = Object.keys(committed.ledger);
  if (ledger.length > 0) out.push(`the go-ahead ledger (${ledger.join(', ')}), which is one product's spend`);
  const hashes = Object.keys(committed.files).filter((file) => !Object.hasOwn(written.files, file));
  if (hashes.length > 0) {
    out.push(`the hash of ${hashes.length} file(s) the template does not carry, or holds no lock entries for (${hashes.slice(0, 3).join(', ')})`);
  }
  return out;
}

/**
 * Everything `--check` refuses in the committed lock and the translated catalogs beside it; empty when all agree.
 * The comparison of the generated files is `staleTemplateI18n`'s.
 */
function lockProblems(i18nDir: string, lock: Lock, refused: readonly Refused[]): string[] {
  const problems = refused.map(refusal);
  const out = new Set(refused.map(({ tag }) => tag));
  const broken = handEdited(
    i18nDir,
    translatedTags(i18nDir, lock).filter((tag) => !out.has(tag)),
  );
  for (const [tag, why] of broken) {
    problems.push(`${tag}: ${TEMPLATE_I18N}/${tag}.json ${why}: restore it; it is never edited by hand.`);
    out.add(tag);
  }
  const found = toolProblems(i18nDir, lock, out);
  if (found.length > 0) {
    problems.push(
      `${TEMPLATE_I18N}: gco-i18n check refuses the template as a product (below). Its fixes are written for a product. ` +
        'A catalog is never edited in the template, not to delete a key and not to mark a value "manual", and a template has ' +
        `no .gco.spec.json to omit a language in. A language is dropped by removing ${TEMPLATE_I18N}/<tag>.json and entries.<tag>, ` +
        `languages.<tag> and files["i18n/<tag>.json"] from ${RELATIVE_LOCK}. Every other repair goes through the translation ` +
        'scaffold: translate there, copy the catalogs and run gco-i18n lock import, ' +
        'then pnpm sync:template-i18n.',
      formatReport(found, 'in a scratch product of the template').trimEnd(),
    );
  }
  problems.push(
    ...hashProblems(
      i18nDir,
      lock,
      translatedTags(i18nDir, lock).filter((tag) => !out.has(tag)),
    ),
  );
  const ledger = Object.keys(lock.ledger);
  if (ledger.length > 0) {
    problems.push(`${RELATIVE_LOCK} holds a go-ahead ledger (${ledger.join(', ')}), which would ship into every scaffold: run pnpm sync:template-i18n, which drops it.`);
  }
  const foreign = Object.keys(lock.files).filter((file) => catalogTag(file) === undefined);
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

/** The generated files' contents, by name, for the authored files in `i18nDir`, and what of the committed lock they leave out. */
export async function buildTemplateI18n(i18nDir: string): Promise<{ files: Record<string, string>; dropped: string[] }> {
  const committed = readCommittedLock(i18nDir);
  const refused = uncarriable(i18nDir, committed);
  if (refused.length > 0) throw new Error(`${TEMPLATE_I18N}: nothing was written.\n${refused.map(refusal).join('\n')}`);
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

    const files: Record<string, string> = {};
    for (const file of GENERATED) files[file] = readFileSync(path.join(scratch, 'i18n', file), 'utf8');
    const lock = parseLock(files['translate.lock']!, 'translate.lock');
    const catalogs = PSEUDO_LOCALES.map((tag) => `i18n/${tag}.json`);
    for (const file of Object.keys(lock.files)) if (!catalogs.includes(file)) delete lock.files[file];
    // `sync` records its copies of the `translate: false` texts for every language the scratch product ships.
    for (const tag of Object.keys(lock.entries)) if (!isPseudo(tag)) delete lock.entries[tag];
    // Carry over the translated languages lock import merged in, and nothing else: no other file's hash, no ledger.
    for (const [tag, entries] of Object.entries(committed.entries)) if (!isPseudo(tag)) lock.entries[tag] = entries;
    for (const [tag, record] of Object.entries(committed.languages)) if (!isPseudo(tag)) lock.languages[tag] = record;
    for (const tag of Object.keys(committed.entries)) {
      const hash = committed.files[catalogPath(tag)];
      if (!isPseudo(tag) && hash !== undefined) lock.files[catalogPath(tag)] = hash;
    }
    files['translate.lock'] = serializeLock(lock);
    return { files, dropped: dropped(committed, lock) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The generated files' contents, by name, for the authored files in `i18nDir`. */
export async function generateTemplateI18n(i18nDir: string): Promise<Record<string, string>> {
  return (await buildTemplateI18n(i18nDir)).files;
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
  const lock = readCommittedLock(i18nDir);
  const refused = uncarriable(i18nDir, lock);
  const problems = lockProblems(i18nDir, lock, refused);
  // A write refuses what `uncarriable` names, so there is nothing to compare until those are gone.
  if (refused.length > 0) return problems;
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
        `gco-i18n check passes the template as a product of its ${translated} translated language(s).`,
    );
    return;
  }
  const { files, dropped: left } = await buildTemplateI18n(i18nDir);
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(i18nDir, file), content);
  console.log(`${TEMPLATE_I18N}: wrote ${Object.keys(files).join(', ')}.`);
  for (const what of left) console.log(`${TEMPLATE_I18N}: left out of ${LOCK}: ${what}.`);
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
