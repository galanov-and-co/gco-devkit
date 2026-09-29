/**
 * A compiled message in icu-minify's form, read and rewritten.
 *
 * The form: a string; POUND (`0`, a plural's count); `["name"]` an argument;
 * `["name", type, …]` a typed node (1 select, 2 plural, 3 selectordinal,
 * 4 number, 5 date, 6 time); `["tag", child, …]` a tag, told apart by a second
 * element that is not a number, or is POUND. A message, and a branch of a
 * select or plural, is a string, POUND or a list of nodes.
 *
 * The runtime reads a message's shape for its guards, and `./build` reads it to
 * check a translation against English and to generate types.
 */
import icuFormat from '../../vendor/icu-minify/esm/production/format.js';
import type { CompiledMessage, FormatOptions, FormatValues } from '../../vendor/icu-minify/esm/production/format.js';

export type { CompiledMessage };

export const POUND = 0;
const FIRST_FORMAT_TYPE = 4;

/** The ICU kind of an argument; `argument` is plain `{x}`. */
export type ArgumentKind = 'argument' | 'select' | 'plural' | 'selectordinal' | 'number' | 'date' | 'time';
const KINDS: readonly ArgumentKind[] = ['argument', 'select', 'plural', 'selectordinal', 'number', 'date', 'time'];

export interface MessageShape {
  /** Each argument with every kind it is used under. */
  readonly args: Map<string, Set<ArgumentKind>>;
  readonly tags: Set<string>;
  /** Each select, plural and selectordinal with its option keys. */
  readonly branches: { readonly name: string; readonly kind: ArgumentKind; readonly keys: readonly string[] }[];
}

type Node = unknown;

const isTag = (n: readonly Node[]): boolean => n.length > 1 && (typeof n[1] !== 'number' || n[1] === POUND);

/** A branch or message body as a list of nodes. */
const asList = (b: Node): readonly Node[] => (Array.isArray(b) ? b : [b]);

export function shapeOf(message: unknown): MessageShape {
  const shape: MessageShape = { args: new Map(), tags: new Set(), branches: [] };
  const add = (name: string, kind: ArgumentKind): void => {
    const kinds = shape.args.get(name) ?? new Set<ArgumentKind>();
    kinds.add(kind);
    shape.args.set(name, kinds);
  };
  const visit = (n: Node): void => {
    if (!Array.isArray(n)) return;
    const [name, type] = n as [string, unknown];
    if (n.length === 1) return add(name, 'argument');
    if (isTag(n)) {
      shape.tags.add(name);
      return n.slice(1).forEach(visit);
    }
    const kind = KINDS[type as number] ?? 'argument';
    add(name, kind);
    if ((type as number) < FIRST_FORMAT_TYPE) {
      const options = n[2] as Record<string, Node>;
      shape.branches.push({ name, kind, keys: Object.keys(options) });
      for (const b of Object.values(options)) asList(b).forEach(visit);
    }
  };
  if (typeof message !== 'string') asList(message).forEach(visit);
  return shape;
}

const FSI = '⁨';
const PDI = '⁩';

/**
 * The message with every interpolated value wrapped in FSI…PDI (i18n.md §5):
 * each argument, number, date, time and plural count. A message without
 * arguments comes back unchanged.
 */
export function isolate(message: CompiledMessage): CompiledMessage {
  return typeof message === 'string' ? message : (isolateList(asList(message)) as CompiledMessage);
}

function isolateList(list: readonly Node[]): Node[] {
  return list.flatMap(isolateNode);
}

function isolateNode(n: Node): Node[] {
  if (n === POUND) return [FSI, POUND, PDI];
  if (!Array.isArray(n)) return [n];
  const [name, type] = n as [string, number];
  if (isTag(n)) return [[name, ...isolateList(n.slice(1))]];
  if (n.length === 1 || type >= FIRST_FORMAT_TYPE) return [FSI, n, PDI];
  const options: Record<string, Node> = {};
  for (const [key, b] of Object.entries(n[2] as Record<string, Node>)) {
    options[key] = typeof b === 'string' ? b : isolateList(asList(b));
  }
  return [[name, type, options]];
}

/** A formatted message: text, or text interleaved with what tag handlers returned. */
export type Formatted<Span> = string | Span | (string | Span)[];

/** icu-minify's formatter, typed for one tag-handler result. */
export function formatMessage<Span>(
  message: CompiledMessage,
  values: Record<string, unknown>,
  options: FormatOptions & { locale: string },
): Formatted<Span> {
  return icuFormat<Span>(message, options.locale, values as FormatValues<Span>, options);
}
