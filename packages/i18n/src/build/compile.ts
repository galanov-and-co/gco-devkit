/**
 * The compiler (design §4.7): parse each ICU message, validate it, compile it
 * to icu-minify's form and drop its metadata. A catalog compiles whole or not
 * at all: every problem is collected and returned, and a caller writes nothing
 * while any remains.
 */
import compileIcu from '../../vendor/icu-minify/esm/production/compile.js';
import type { CompiledMessage } from '../shared/format.js';
import { shapeOf } from './shape.js';
import type { MessageShape } from './shape.js';
import { pluralProblems, shapeProblems, translationProblems } from './validate.js';

/**
 * `i18n/en.json` parsed. The compiler reads `message`; `gco-i18n` reads the optional fields beside it (`translate`,
 * `identicalAllowed`, `maxLength`, `placeholders`, `tone`).
 */
export type SourceCatalog = Readonly<
  Record<string, { readonly message: string; readonly context: string; readonly [field: string]: unknown }>
>;

/** A translation: each key's message, bare or with metadata beside it (which the compiler drops). */
export type TranslationCatalog = Readonly<
  Record<string, string | { readonly message: string; readonly [field: string]: unknown }>
>;

export interface CompileProblem {
  readonly key: string;
  readonly problem: string;
}

export interface CompiledLanguage {
  /** `{ key: compiledMessage }`, no metadata: the file `sync` writes as `<locale>.json`. */
  readonly catalog: Readonly<Record<string, CompiledMessage>>;
  readonly problems: readonly CompileProblem[];
}

export interface CompiledSource extends CompiledLanguage {
  /** English's shapes, which every translation is checked against. */
  readonly shapes: Readonly<Record<string, MessageShape>>;
}

type Node = unknown;
const FIRST_FORMAT_TYPE = 4;

/**
 * icu-minify keeps a named style (`percent`, `short`) as a string, which its production formatter looks up in
 * `formats` and silently drops when absent; the compiler replaces each with its `Intl` options.
 */
const STYLES: Readonly<Record<number, Readonly<Record<string, object>>>> = {
  4: { integer: { maximumFractionDigits: 0 }, percent: { style: 'percent' } },
  5: Object.fromEntries(['short', 'medium', 'long', 'full'].map((s) => [s, { dateStyle: s }])),
  6: Object.fromEntries(['short', 'medium', 'long', 'full'].map((s) => [s, { timeStyle: s }])),
};

function resolveStyles(n: Node): Node {
  if (!Array.isArray(n) || n.length === 1) return n;
  const [name, type, style] = n as [string, unknown, unknown];
  if (typeof type !== 'number' || type === 0) return [name, ...n.slice(1).map(resolveStyles)];
  if (type < FIRST_FORMAT_TYPE) {
    // No prototype: icu-minify reads `options[value]`, and a value such as `constructor` must fall to `other`.
    const options = Object.create(null) as Record<string, Node>;
    for (const [key, b] of Object.entries(style as Record<string, Node>)) {
      options[key] = Array.isArray(b) ? b.map(resolveStyles) : b;
    }
    return [name, type, options];
  }
  if (typeof style !== 'string') return n;
  const resolved = STYLES[type]?.[style];
  if (resolved === undefined) throw new Error(`unknown style "${style}" for {${name}}`);
  return [name, type, resolved];
}

/** One message compiled, or the problems that stop it. */
function compileMessage(
  source: string,
  locale: string,
): { message?: CompiledMessage; shape?: MessageShape; problems: string[] } {
  let message: CompiledMessage;
  try {
    const compiled = compileIcu(source);
    message = typeof compiled === 'string' ? compiled : (compiled.map(resolveStyles) as CompiledMessage);
  } catch (error) {
    return { problems: [`does not compile: ${(error as Error).message}`] };
  }
  const shape = shapeOf(message);
  const problems = shapeProblems(shape);
  problems.push(...pluralProblems(shape, locale));
  return problems.length > 0 ? { problems } : { message, shape, problems };
}

const messageOf = (value: TranslationCatalog[string]): string => (typeof value === 'string' ? value : value.message);

/** English's shapes as a Map, built once per compiled source: one lookup per key, and own keys only. */
const ENGLISH = new WeakMap<object, ReadonlyMap<string, MessageShape>>();

function englishOf(source: CompiledSource): ReadonlyMap<string, MessageShape> {
  let english = ENGLISH.get(source.shapes);
  if (english === undefined) {
    english = new Map(Object.entries(source.shapes));
    ENGLISH.set(source.shapes, english);
  }
  return english;
}

/** Each key compiled and checked; against English when given, else collecting English's shapes. */
function compileEntries(catalog: TranslationCatalog, locale: string, english?: ReadonlyMap<string, MessageShape>) {
  // No prototype, so a key such as `__proto__` is an entry like any other.
  const compiled = Object.create(null) as Record<string, CompiledMessage>;
  const shapes = Object.create(null) as Record<string, MessageShape>;
  const problems: CompileProblem[] = [];
  let inEnglish = 0;
  for (const [key, value] of Object.entries(catalog)) {
    const expected = english?.get(key);
    if (english !== undefined && expected === undefined) {
      problems.push({ key, problem: 'is not in English' });
      continue;
    }
    inEnglish += 1;
    const result = compileMessage(messageOf(value), locale);
    const found = result.problems;
    if (result.shape !== undefined && expected !== undefined) {
      found.push(...translationProblems(result.shape, expected));
    }
    for (const problem of found) problems.push({ key, problem });
    if (found.length === 0 && result.message !== undefined && result.shape !== undefined) {
      compiled[key] = result.message;
      if (english === undefined) shapes[key] = result.shape;
    }
  }
  return { compiled, shapes, problems, inEnglish };
}

/** Compiles English; its shapes are the reference every translation is checked against. */
export function compileSource(en: SourceCatalog): CompiledSource {
  const { compiled, problems, shapes } = compileEntries(en, 'en');
  return { catalog: compiled, problems, shapes };
}

/**
 * Compiles one translation against English: every English key present, no other key, each message with
 * English's arguments and tags, and plural variants the language selects.
 */
export function compileTranslation(
  catalog: TranslationCatalog,
  options: { readonly locale: string; readonly source: CompiledSource },
): CompiledLanguage {
  const english = englishOf(options.source);
  const { compiled, problems, inEnglish } = compileEntries(catalog, options.locale, english);
  // Every English key was met in the catalog exactly when the count of catalog keys in English equals English's.
  if (inEnglish < english.size) {
    for (const key of english.keys()) {
      if (!Object.hasOwn(catalog, key)) problems.push({ key, problem: 'has no translation' });
    }
  }
  return { catalog: compiled, problems };
}
