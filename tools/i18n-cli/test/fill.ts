/**
 * Test, bench and E2E helper: writes what `translate` (Phase 9) will write, without a model. Every catalog in the
 * product's sets gets a value for every English key, in the language's own script, with the lock entries and catalog
 * hashes translate records. Deterministic, so a fixture filled twice is byte-identical.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { LANGUAGES, getPseudoLocale } from '@galanov-and-co/i18n/registry';

import { LOCK_FILE, preflight, readLock, readProduct, recordCatalog, sourceHash, valueHash, writeLock } from '../src/index.js';
import type { Entry, EntryKind, LanguageRecord } from '../src/index.js';
import { derivedHash, modeOf } from '../src/translate/plan.js';

const COMPOSITE: Readonly<Record<string, string>> = { Jpan: 'Hira', Kore: 'Hang', Hans: 'Hani', Hant: 'Hani' };
const LETTERS = new Map<string, string[]>();

/** The first 26 letters of `script`, found by scanning the code space once per script. */
function lettersOf(script: string): string[] {
  const key = COMPOSITE[script] ?? script;
  let letters = LETTERS.get(key);
  if (letters === undefined) {
    const pattern = new RegExp(`^(?=\\p{Script=${key}})\\p{L}$`, 'u');
    letters = [];
    for (let cp = 0x41; cp < 0x30000 && letters.length < 26; cp += 1) {
      const ch = String.fromCodePoint(cp);
      if (pattern.test(ch) && ch.toLowerCase() === ch) letters.push(ch);
    }
    LETTERS.set(key, letters);
  }
  return letters;
}

/** Rewrites the letters of an ICU message's literal text (even brace depth, outside tags) with `map`. */
function mapLiterals(message: string, map: (ch: string) => string, keep: readonly string[]): string {
  let out = '';
  let depth = 0;
  for (let i = 0; i < message.length; i += 1) {
    const ch = message[i] as string;
    const term = depth % 2 === 0 ? keep.find((t) => message.startsWith(t, i)) : undefined;
    if (term !== undefined) {
      out += term;
      i += term.length - 1;
    } else if (ch === '{') {
      depth += 1;
      out += ch;
    } else if (ch === '}') {
      depth -= 1;
      out += ch;
    } else if (ch === '<' && depth % 2 === 0) {
      const end = message.indexOf('>', i);
      out += message.slice(i, end + 1);
      i = end;
    } else out += depth % 2 === 0 && /[A-Za-z]/.test(ch) ? map(ch) : ch;
  }
  return out;
}

/** Every plural and selectordinal reduced to its `other` branch, which every language selects. */
const otherOnly = (message: string): string =>
  message.replace(/(\{\w+, (?:plural|selectordinal),)((?:\s*(?:=\d+|zero|one|two|few|many)\s*\{[^{}]*\})+)/g, '$1');

/** A translation of `message` into `tag`: its literal letters in the language's script. */
export function translateFake(message: string, tag: string, keep: readonly string[] = []): string {
  const pseudo = getPseudoLocale(tag);
  const script = pseudo?.script ?? LANGUAGES.find((l) => l.code === tag)?.script ?? 'Latn';
  if (script === 'Latn') {
    const rot = (ch: string): string => {
      const base = ch <= 'Z' ? 65 : 97;
      return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
    };
    return mapLiterals(otherOnly(message), rot, keep);
  }
  const letters = lettersOf(script);
  return mapLiterals(otherOnly(message), (ch) => letters[(ch.toLowerCase().charCodeAt(0) - 97) % letters.length] as string, keep);
}

export interface FillOptions {
  /** The kind per language; default `model`, `pseudo` for the pseudo-locales. */
  readonly kinds?: Readonly<Record<string, EntryKind>>;
  /** Per language, the qualification record to write. */
  readonly languages?: Readonly<Record<string, LanguageRecord>>;
  /** Keys left without a review record (unreviewed model entries), as `<tag> <key>`. */
  readonly unreviewed?: readonly string[];
  /** Fill only these languages; default every language of the product. */
  readonly only?: readonly string[];
}

const CELL = { model: 'fake-1', provider: 'fake', row: 'balanced' } as const;

/**
 * Fills every catalog of the product's languages: an existing non-empty value is kept (a hand-written fixture
 * value, `manual` included), every other key gets `translateFake`'s value; then records the entries and hashes.
 * Run it after sync, which creates the catalogs.
 */
export function fill(root: string, options: FillOptions = {}): void {
  const product = readProduct(root);
  const { ready, problems } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(`fill: preflight failed: ${JSON.stringify(problems)}`);
  const keep = ((product.spec as { i18n: { keep?: string[] } }).i18n.keep ?? []) as string[];
  const lock = readLock(path.join(root, LOCK_FILE));
  for (const tag of ready.languages) {
    if (tag === 'en' || (options.only !== undefined && !options.only.includes(tag))) continue;
    const file = path.join(root, 'i18n', `${tag}.json`);
    const catalog = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string | { message: string; manual?: boolean }>;
    const entries: Record<string, Entry> = {};
    const kind = options.kinds?.[tag] ?? (getPseudoLocale(tag) === undefined ? 'model' : 'pseudo');
    for (const [key, english] of Object.entries(ready.en)) {
      const existing = catalog[key];
      const manual = typeof existing === 'object' && existing.manual === true;
      const message =
        existing !== undefined && (typeof existing === 'string' ? existing : existing.message) !== ''
          ? typeof existing === 'string'
            ? existing
            : existing.message
          : english['translate'] === false
            ? english.message
            : translateFake(english.message, tag, keep);
      if (existing === undefined || (typeof existing === 'string' && existing === '')) catalog[key] = message;
      const entryKind: EntryKind = manual ? 'manual' : english['translate'] === false ? 'copy' : kind;
      const reviewed = entryKind === 'model' && !(options.unreviewed ?? []).includes(`${tag} ${key}`);
      entries[key] = {
        kind: entryKind,
        source: sourceHash(english),
        value: valueHash(message),
        ...(entryKind === 'model' ? { translator: CELL } : {}),
        ...(reviewed ? { review: { ...CELL, provider: 'fake-other', result: 'pass' as const } } : {}),
      };
    }
    lock.entries[tag] = entries;
    const record = options.languages?.[tag];
    if (record !== undefined) lock.languages[tag] = record;
    writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
    recordCatalog(lock, tag, catalog);
  }
  // A transliterated entry records what it was derived from, as translate writes it: the source language's value.
  for (const tag of ready.languages) {
    const { from } = modeOf(tag, ready.languages);
    if (from === undefined) continue;
    const source = JSON.parse(readFileSync(path.join(root, 'i18n', `${from}.json`), 'utf8')) as Record<string, string | { message: string }>;
    for (const [key, entry] of Object.entries(lock.entries[tag] ?? {})) {
      const value = source[key];
      if (entry.kind !== 'transliterated' || value === undefined) continue;
      (lock.entries[tag] as Record<string, Entry>)[key] = { ...entry, derived: derivedHash(tag, typeof value === 'string' ? value : value.message) };
    }
  }
  writeLock(path.join(root, LOCK_FILE), lock);
}
