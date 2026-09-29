/**
 * A compiled message in icu-minify's form, read and rewritten.
 *
 * The form: a string; POUND (`0`, a plural's count); `["name"]` an argument;
 * `["name", type, …]` a typed node (1 select, 2 plural, 3 selectordinal,
 * 4 number, 5 date, 6 time); `["tag", child, …]` a tag, told apart by a second
 * element that is not a number, or is POUND. A message, and a branch of a
 * select or plural, is a string, POUND or a list of nodes.
 *
 * The runtime reads a message's argument and tag names for its guards;
 * `./build` reads its full shape (`src/build/shape.ts`).
 */
import icuFormat from '../../vendor/icu-minify/esm/production/format.js';
import type { CompiledMessage, FormatOptions, FormatValues } from '../../vendor/icu-minify/esm/production/format.js';

export type { CompiledMessage };

export const POUND = 0;
export const FIRST_FORMAT_TYPE = 4;

/** A node of a compiled message: a string, POUND, or a list (see above). */
export type Node = unknown;

const isTag = (n: readonly Node[]): boolean => n.length > 1 && (typeof n[1] !== 'number' || n[1] === POUND);

/** A branch or message body as a list of nodes. */
const asList = (b: Node): readonly Node[] => (Array.isArray(b) ? b : [b]);

/**
 * Calls `onNode` for each argument, typed node and tag of a message, depth first, with whether the node is a tag;
 * the walk enters tags and every select or plural branch.
 */
export function walk(message: unknown, onNode: (n: readonly Node[], tag: boolean) => void): void {
  const visit = (n: Node): void => {
    if (!Array.isArray(n)) return;
    const tag = isTag(n);
    onNode(n, tag);
    if (tag) n.slice(1).forEach(visit);
    else if ((n[1] as number) < FIRST_FORMAT_TYPE) {
      for (const b of Object.values(n[2] as Record<string, Node>)) asList(b).forEach(visit);
    }
  };
  if (typeof message !== 'string') asList(message).forEach(visit);
}

/** The names a message's arguments and tags use: what `t` must be given. */
export function namesOf(message: unknown): { args: string[]; tags: string[] } {
  const args = new Set<string>();
  const tags = new Set<string>();
  walk(message, (n, tag) => (tag ? tags : args).add(n[0] as string));
  return { args: [...args], tags: [...tags] };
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
  // No prototype: icu-minify reads `options[value]`, and a value such as `constructor` must fall to `other`.
  const options = Object.create(null) as Record<string, Node>;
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
