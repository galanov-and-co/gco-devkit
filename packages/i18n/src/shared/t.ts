/**
 * `t`: messages of one language's compiled catalog, formatted by icu-minify's
 * production formatter with the language's formatters (design §4.7). This file
 * adds what the formatter leaves out: a missing key or parameter throws, every
 * interpolated value is isolated, and only the message's own arguments and tags
 * reach the formatter.
 */
import { MissingMessageError, MissingParamError, UnmappedTagError } from './errors.js';
import { formatMessage, isolate, namesOf } from './format.js';
import type { CompiledMessage, Formatted } from './format.js';
import type { Formatters } from './formatters.js';
import type { LocaleTag } from './locale.js';
import { spanOf, toHtml } from './markup.js';
import type { Part, Span } from './markup.js';

/**
 * One language's compiled catalog: `{ key: compiledMessage }` in icu-minify's form, no metadata. `./build` is its
 * only writer; values are `unknown`, so a JSON `import`, a `require` or a `JSON.parse` result passes uncast.
 */
export type CompiledCatalog = Readonly<Record<string, unknown>>;

/** Empty in the package; the generated types (entry `./build`) register the product's messages in it. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- a product augments it (declaration merging)
export interface Register {}
type MessageTable = Record<string, { params: object; tags: string }>;
type Messages = Register extends { messages: infer M extends MessageTable }
  ? M
  : Record<string, { params: Record<string, unknown>; tags: never }>;
// `& string` is redundant for the default table but not for a registered one whose keys include numbers.
// eslint-disable-next-line @typescript-eslint/no-duplicate-type-constituents -- see above
export type MessageKey = keyof Messages & string;
type MessageParams<K extends MessageKey> = Messages[K]['params'];
type MessageTags<K extends MessageKey> = Messages[K]['tags'];
/** `params` may be left out only when the message has no argument. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}` is the empty params object being tested
type ParamArgs<K extends MessageKey> = {} extends MessageParams<K>
  ? [params?: MessageParams<K>]
  : [params: MessageParams<K>];
/** `tags` is required, with exactly the message's tag names, when it has any; forbidden when it has none. */
export type TaggedArgs<K extends MessageKey, Render> = [MessageTags<K>] extends [never]
  ? ParamArgs<K>
  : [params: MessageParams<K>, tags: Readonly<Record<MessageTags<K>, Render>>];

export interface T {
  /** Plain text; a tagged message returns its words without the tags. */
  <K extends MessageKey>(key: K, ...params: ParamArgs<K>): string;
  /** Escaped HTML for `set:html` / `{@html}`; each mapping gets the escaped inner HTML, its return is trusted. */
  html<K extends MessageKey>(key: K, ...args: TaggedArgs<K, (innerHtml: string) => string>): string;
  readonly locale: LocaleTag;
}

export interface CreateTOptions {
  locale: LocaleTag;
  formatters: Formatters;
  timeZone?: string;
}

/** What `t.jsx` renders: the split with every tag mapped, checked as `t.html` checks it. */
export type Split = (key: string, params: object | undefined, tags: object | undefined) => Part[];

interface Entry {
  readonly message: CompiledMessage;
  readonly args: readonly string[];
  readonly tags: readonly string[];
}

/** Each catalog's analysed messages, shared by every `t` made from it. */
const ENTRIES = new WeakMap<CompiledCatalog, Map<string, Entry>>();
const SPLITS = new WeakMap<T, Split>();

/** Plain `t` maps every tag to this, so a tag's children are already strings. */
const join = (children: string[]): string => children.join('');
const asParts = <S>(out: Formatted<S>): (string | S)[] => (Array.isArray(out) ? out : [out]);

export function createT(catalog: CompiledCatalog, options: CreateTOptions): T {
  const { locale } = options;
  const formatOptions = {
    locale,
    formatters: options.formatters as unknown as Parameters<typeof formatMessage>[2]['formatters'],
    timeZone: options.timeZone,
  };
  let entries = ENTRIES.get(catalog);
  if (entries === undefined) ENTRIES.set(catalog, (entries = new Map<string, Entry>()));
  const held = entries;

  const entry = (key: string): Entry => {
    let e = held.get(key);
    if (e !== undefined) return e;
    if (!Object.hasOwn(catalog, key)) throw new MissingMessageError(key, locale);
    const message = catalog[key] as CompiledMessage;
    e = { message: isolate(message), ...namesOf(message) };
    held.set(key, e);
    return e;
  };

  const run = <S>(key: string, params: object | undefined, handler: (tag: string) => (c: (string | S)[]) => S) => {
    const e = entry(key);
    const values: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const arg of e.args) {
      const value: unknown = params != null && Object.hasOwn(params, arg) ? (params as Record<string, unknown>)[arg] : undefined;
      if (value == null) throw new MissingParamError(key, locale, arg);
      values[arg] = value;
    }
    for (const tag of e.tags) values[tag] = handler(tag);
    return formatMessage<S>(e.message, values, formatOptions);
  };

  const split: Split = (key, params, tags) => {
    for (const tag of entry(key).tags) {
      if (tags == null || !Object.hasOwn(tags, tag) || typeof (tags as Record<string, unknown>)[tag] !== 'function') {
        throw new UnmappedTagError(key, locale, tag);
      }
    }
    return asParts<Span>(run<Span>(key, params, spanOf));
  };

  const t = (key: string, params?: object): string => asParts(run<string>(key, params, () => join)).join('');
  const html = (key: string, params?: object, tags?: Record<string, (innerHtml: string) => string>): string =>
    toHtml(split(key, params, tags), tags ?? {});
  const made = Object.assign(t, { html, locale }) as unknown as T;
  SPLITS.set(made, split);
  return made;
}

/** The split behind a `t` from {@link createT}, for `t.jsx` (`./react`); not exported from any entry. */
export function splitOf(t: T): Split {
  const split = SPLITS.get(t);
  if (split === undefined) throw new TypeError('withJsx takes a t made by createT or catalogFor');
  return split;
}

/** Removes every U+2068 and U+2069 and changes nothing else (PD-47). */
export function stripIsolates(s: string): string {
  return s.replace(/[⁨⁩]/g, '');
}
