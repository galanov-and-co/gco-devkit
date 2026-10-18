/**
 * `plan()`: what a run must do, read from the spec's languages, `en.json`, each catalog and the lock. A key is planned
 * for a language when its value there is stale against its lock entry, looked up by language and key (`stale`): the
 * value is missing or empty, there is no entry, the entry's recorded source hash (of the English, context,
 * placeholders, `maxLength` and tone) no longer matches, its kind is not the one the language's mode writes, a model
 * value has no review, or a transliterated value was derived from another source value or table. The run's options
 * (`--keys`, `--redo`, `--retry-disputed`) plan current keys again; `manual` values and `translate: false` copies
 * follow their own rules (`languagePlan`). It reads only; a product whose every pair is current plans no model unit,
 * so a second run makes no call.
 */
import { TRANSLITERATED, transliterationId } from '@galanov-and-co/i18n/build';
import type { SourceCatalog, TranslationCatalog } from '@galanov-and-co/i18n/build';

import { digest } from '../lock/format.js';
import type { Entry } from '../lock/format.js';
import { isManual, messageOf, sourceHash } from '../lock/hash.js';
import type { Ready } from '../preflight/index.js';
import type { Problem } from '../problem.js';
import { EN_FILE } from '../product.js';
import type { Product } from '../product.js';
import { isPseudo } from '../sync/output.js';

/** One English unit a model translates. */
export interface Unit {
  readonly key: string;
  readonly english: SourceCatalog[string];
  /** A person's text for the previous English: the `manual` value whose English changed. */
  readonly reference?: string;
  /** A transliterated unit's source language value. */
  readonly source?: string;
  /** The value a named key's translation replaces, with the run's remark on it (`--keys` with `--note`). */
  readonly earlier?: { readonly translation: string; readonly remark: string };
  /**
   * Planned only because `--keys` names it: its value and review record are current, and nothing else makes it work.
   * A batch of such units alone gives the language no verdict (run.ts).
   */
  readonly forced?: true;
}

/**
 * How a language is written: by a model; by a fixed transform of English (the pseudo-locales); or transliterated
 * from another language of the product (decisions.md PD-22).
 */
export type Mode = 'model' | 'pseudo' | 'transliterated';

export interface LanguagePlan {
  readonly tag: string;
  readonly mode: Mode;
  /** The language a transliterated one is derived from. */
  readonly from?: string;
  /** Units to write: by a model, by the pseudo transform, or by transliteration, per the mode. */
  readonly needed: readonly Unit[];
  /** `translate: false` keys whose copy of the English is missing or out of date. */
  readonly copies: readonly string[];
  /** `manual` values whose English is unchanged and that the lock does not yet record as manual. */
  readonly manual: readonly string[];
  /** Catalog keys English no longer has. */
  readonly orphans: readonly string[];
  /** Disputed keys (`--retry-disputed`) and named keys (`--keys`) left alone because the language's verdict is "cannot". */
  readonly unretried?: number;
  /** Named keys (`--keys`) left alone because their value is a person's (`manual`). */
  readonly kept?: readonly string[];
  /**
   * A model language whose every key a model writes is planned as the run's own work, none only because `--keys`
   * names it: the run judges the whole language, so its verdict replaces the one on record (qualify.ts `verdictAfter`).
   */
  readonly whole?: true;
}

export interface PlanOptions {
  /** Plan only these languages and those transliterated from them. */
  readonly only?: readonly string[];
  /** Plan a model value whose review ended `disputed` again (`--retry-disputed`); a routine run leaves it. */
  readonly retryDisputed?: boolean;
  /** Plan these keys' model values again, whatever the lock records of them (`--keys`). */
  readonly keys?: readonly string[];
  /** What was wrong with the named keys' values, in one line (`--note`): each unit carries it with the value it replaces. */
  readonly note?: string;
  /**
   * Plan every key a model writes in the covered languages again, whatever the lock records of them and whatever the
   * language's verdict (`--redo`, whose languages are `only`): `manual` values and `translate: false` copies stay as a
   * routine run leaves them.
   */
  readonly redo?: boolean;
}

/**
 * Why a run cannot translate `keys` again: a key English does not have, and one it marks `translate: false`, which no
 * model writes in any language. A key named twice is one key, here as in the plan.
 */
export function keyProblems(en: SourceCatalog, keys: readonly string[] = []): Problem[] {
  return [...new Set(keys)].flatMap((key): Problem[] => {
    if (!Object.hasOwn(en, key)) return [{ file: EN_FILE, key, problem: '--keys names it, and English has no such key.', fix: `name keys of ${EN_FILE}.` }];
    if (en[key]?.['translate'] !== false) return [];
    const problem = '--keys names it, and it is `translate: false`: every language holds a copy of the English.';
    return [{ file: EN_FILE, key, problem, fix: 'leave it out of --keys.' }];
  });
}

/**
 * Why a run cannot translate the languages `tags` again whole (`--redo`): a tag the product does not ship, English, and
 * a language no model writes, a pseudo-locale or one transliterated from another (it follows its source).
 */
export function redoProblems(languages: readonly string[], tags: readonly string[]): Problem[] {
  const fix = 'name languages of the product a model writes; a derived language is written again with its source.';
  return [...new Set(tags)].flatMap((tag): Problem[] => {
    const at = { file: `i18n/${tag}.json`, language: tag, fix };
    if (tag === 'en') return [{ ...at, file: EN_FILE, problem: '--redo names it, and English is the source no model writes.' }];
    if (!languages.includes(tag)) return [{ ...at, problem: '--redo names it, and the product ships no such language.' }];
    const { mode, from } = modeOf(tag, languages);
    if (mode === 'pseudo') return [{ ...at, problem: '--redo names it, and it is a pseudo-locale, written from English by a transform.' }];
    return mode === 'transliterated' ? [{ ...at, problem: `--redo names it, and it is transliterated from ${from as string}.` }] : [];
  });
}

/** The mode of `tag` in a product that ships `languages`. */
export function modeOf(tag: string, languages: readonly string[]): { mode: Mode; from?: string } {
  if (isPseudo(tag)) return { mode: 'pseudo' };
  const from = TRANSLITERATED[tag];
  // Derived only from a language the product ships; otherwise a model writes it like any other.
  return from !== undefined && languages.includes(from) ? { mode: 'transliterated', from } : { mode: 'model' };
}

/** What a transliterated value was derived from: the table's identity and the source language's value. */
export const derivedHash = (tag: string, source: string): string => digest(`${transliterationId(tag)}\u0000${source}`);

/** The entry kind a language's written values carry, by its mode. */
const KIND: Readonly<Record<Mode, Entry['kind']>> = { model: 'model', pseudo: 'pseudo', transliterated: 'transliterated' };

interface StaleContext {
  readonly hash: string;
  readonly mode: Mode;
  /** A transliterated unit's `derivedHash`. */
  readonly derived?: string;
}

/**
 * Whether `key`'s value must be written again: missing, empty, unrecorded, its English changed, not yet of the mode's
 * kind, a model value unreviewed, or a transliterated value derived from another source value or table.
 */
function stale(value: TranslationCatalog[string] | undefined, entry: Entry | undefined, context: StaleContext): boolean {
  if (value === undefined || messageOf(value).trim() === '' || entry === undefined) return true;
  if (entry.source !== context.hash || entry.kind !== KIND[context.mode]) return true;
  if (context.mode === 'transliterated') return entry['derived'] !== context.derived;
  return context.mode === 'model' && entry.review === undefined;
}

/** The catalogs a plan reads, by tag; a catalog the preflight let through is an object. */
export type Catalogs = ReadonlyMap<string, TranslationCatalog | string>;

/** What a language's plan reads: the catalogs and the preflight's result. */
export interface PlanInput {
  readonly catalogs: Catalogs;
  readonly ready: Ready;
}

/**
 * `tag`'s plan. A transliterated language's units are those whose source value (in `catalogs`) is present and changed
 * since it was derived; `translate` plans it after its source is written.
 */
export function languagePlan(tag: string, { catalogs, ready }: PlanInput, options: Omit<PlanOptions, 'only'> = {}): LanguagePlan {
  const { mode, from } = modeOf(tag, ready.languages);
  const catalog = catalogs.get(tag) as TranslationCatalog;
  const sources = from === undefined ? undefined : (catalogs.get(from) as TranslationCatalog | undefined);
  const entries = ready.lock.entries[tag] ?? {};
  // A "cannot" language's current keys are not planned again for `--retry-disputed` or `--keys`: a run of part of a
  // language never raises its verdict (qualify.ts `verdictAfter`), so it stays excluded whatever they are written as.
  // `--redo` plans them, and a run of every key's verdict replaces the one on record.
  const cannot = ready.lock.languages[tag]?.verdict?.value === 'cannot';
  const redo = options.redo === true;
  /** A current key a model writes that the run does not plan as its own work: the run judges part of the language. */
  let partial = mode !== 'model';
  const named = new Set(options.keys ?? []);
  /**
   * A unit a model or the pseudo transform writes. A model's carries the value it replaces and the run's remark when
   * it is a named key that has one.
   */
  const unit = (key: string, english: SourceCatalog[string]): Unit => {
    const value = catalog[key];
    const translation = value === undefined ? '' : messageOf(value);
    const remarked = mode === 'model' && options.note !== undefined && named.has(key) && translation.trim() !== '';
    return { key, english, ...(remarked ? { earlier: { translation, remark: options.note as string } } : {}) };
  };
  let unretried = 0;
  const needed: Unit[] = [];
  const copies: string[] = [];
  const manual: string[] = [];
  const kept: string[] = [];
  for (const [key, english] of Object.entries(ready.en)) {
    const value = catalog[key];
    const entry = entries[key];
    const hash = sourceHash(english);
    if (english['translate'] === false) {
      if (value === undefined || messageOf(value) !== english.message || entry?.kind !== 'copy' || entry.source !== hash) copies.push(key);
      continue;
    }
    const outdated = entry !== undefined && entry.source !== hash;
    // A manual value whose English changed: a model writes it again with the person's text as reference; a
    // transliterated language takes it below.
    if (isManual(value) && (sources === undefined || !outdated)) {
      const text = messageOf(value as TranslationCatalog[string]);
      if (outdated) needed.push({ key, english, reference: text });
      else {
        if (entry?.kind !== 'manual') manual.push(key);
        // A person's value for the current English is theirs to change: no run writes over it.
        if (named.has(key)) kept.push(key);
      }
      continue;
    }
    if (sources === undefined) {
      if (stale(value, entry, { hash, mode })) needed.push(unit(key, english));
      else if (mode === 'model') {
        const disputed = options.retryDisputed === true && entry?.review?.result === 'disputed';
        if (redo || (disputed && !cannot)) needed.push(unit(key, english));
        else {
          partial = true;
          if (cannot && (disputed || named.has(key))) unretried += 1;
          else if (named.has(key)) needed.push({ ...unit(key, english), forced: true });
        }
      }
      continue;
    }
    const source = sources[key];
    // No source value yet: nothing to derive from, and check reports the key missing.
    if (source === undefined || messageOf(source).trim() === '') continue;
    // A person's value gives way only to a source value for the current English: until the source language has one, it stays.
    if (isManual(value) && ready.lock.entries[from as string]?.[key]?.source !== hash) continue;
    const derived = derivedHash(tag, messageOf(source));
    if (stale(value, entry, { hash, mode, derived })) needed.push({ key, english, source: messageOf(source) });
  }
  // A key English dropped goes from the catalog and the lock, including an entry whose value the catalog no longer has.
  const orphans = [...new Set([...Object.keys(catalog), ...Object.keys(entries)])].filter((key) => !Object.hasOwn(ready.en, key));
  const left = { ...(unretried > 0 ? { unretried } : {}), ...(kept.length > 0 ? { kept } : {}), ...(partial ? {} : { whole: true as const }) };
  return { tag, mode, ...(from === undefined ? {} : { from }), needed, copies, manual, orphans, ...left };
}

/**
 * Every language's plan, in the product's language order; a catalog the preflight let through is an object. `only`
 * covers the languages it names and those transliterated from them: a derived language is written, by no model, in
 * the run that writes its source.
 */
export function plan(product: Product, ready: Ready, options: PlanOptions = {}): LanguagePlan[] {
  const covered = (tag: string | undefined): boolean => options.only === undefined || (tag !== undefined && options.only.includes(tag));
  return ready.languages
    .filter((tag) => tag !== 'en' && (covered(tag) || covered(modeOf(tag, ready.languages).from)))
    .map((tag) => languagePlan(tag, { catalogs: product.catalogs, ready }, options));
}
