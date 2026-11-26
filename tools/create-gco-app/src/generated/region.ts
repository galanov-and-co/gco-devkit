/**
 * The marked bindings region at the end of a worker's `wrangler.toml`.
 *
 * `add` rewrites the text from `BINDINGS_BEGIN_MARK` through `BINDINGS_END_MARK` and leaves
 * every byte around it. The only text a product writes inside it is each D1's
 * `database_id`, which a rewrite carries per environment table and binding (`keepIds`).
 * A file with no begin mark, or a begin mark with no end mark after it, is refused, naming
 * the file: `add` never guesses where a product's own text stops.
 */
import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK } from './marks.js';

export interface RegionParts {
  /** The text before the begin mark's line. */
  readonly before: string;
  /** The begin mark's line through the end mark's line, its line break included. */
  readonly region: string;
  /** The text after the end mark's line. */
  readonly after: string;
}

/**
 * Whether `text` holds one closed region, no begin mark, a begin mark with no end mark after it, or more than one
 * begin mark. Only `closed` is a region `splitRegion` reads.
 */
export type RegionState = 'closed' | 'missing' | 'unclosed' | 'doubled';

interface Found {
  readonly begins: number[];
  readonly end: number;
}

/** The line indexes of every begin mark, and of the first end mark after the first. A mark starts its line. */
function findMarks(lines: readonly string[]): Found {
  const begins = lines.flatMap((line, index) => (line.trimEnd() === BINDINGS_BEGIN_MARK ? [index] : []));
  const first = begins[0] ?? -1;
  const end = first === -1 ? -1 : lines.findIndex((line, index) => index > first && line.trimEnd() === BINDINGS_END_MARK);
  return { begins, end };
}

export function regionState(text: string): RegionState {
  const { begins, end } = findMarks(text.split('\n'));
  if (begins.length === 0) return 'missing';
  if (end === -1) return 'unclosed';
  return begins.length > 1 ? 'doubled' : 'closed';
}

/** Split `text` around its region; `file` names it in a refusal. */
export function splitRegion(text: string, file: string): RegionParts {
  const lines = text.split('\n');
  const { begins, end } = findMarks(lines);
  const begin = begins[0];
  if (begin === undefined) {
    throw new Error(
      `${file} has no generated bindings region: add its marker line "${BINDINGS_BEGIN_MARK}" ` +
        `and, after it, "${BINDINGS_END_MARK}", then re-run the command.`,
    );
  }
  if (end === -1) {
    throw new Error(
      `${file} opens its generated bindings region but never closes it: add the line "${BINDINGS_END_MARK}" ` +
        'after the region, then re-run the command.',
    );
  }
  if (begins.length > 1) {
    throw new Error(`${file} holds more than one "${BINDINGS_BEGIN_MARK}" line: keep one region, then re-run the command.`);
  }
  const join = (part: readonly string[]): string => part.map((line) => `${line}\n`).join('');
  const tail = lines.slice(end + 1);
  return {
    before: join(lines.slice(0, begin)),
    region: join(lines.slice(begin, end + 1)),
    // `split` leaves '' after a final line break: the tail is that text verbatim.
    after: tail.join('\n'),
  };
}

/** `text` with its region replaced by `region` (marks included); every byte around it is kept. */
export function replaceRegion(text: string, region: string, file: string): string {
  const { before, after } = splitRegion(text, file);
  return before + region + after;
}

const TABLE_HEADER = /^\s*\[\[([^\]]+)\]\]\s*$/;
const BINDING_LINE = /^\s*binding\s*=\s*"([^"]*)"/;
const ID_LINE = /^\s*database_id\s*=/;

/** Each `[[<table>]]` block's binding and its `database_id` line, keyed `<table>\0<binding>`. */
function idLines(region: string): Map<string, string> {
  const ids = new Map<string, string>();
  let table = '';
  let binding = '';
  let idLine: string | undefined;
  const flush = (): void => {
    if (table && binding && idLine !== undefined) ids.set(`${table}\0${binding}`, idLine);
  };
  for (const line of region.split('\n')) {
    const header = TABLE_HEADER.exec(line);
    if (header) {
      flush();
      table = header[1]!;
      binding = '';
      idLine = undefined;
      continue;
    }
    const named = BINDING_LINE.exec(line);
    if (named) binding = named[1]!;
    else if (ID_LINE.test(line)) idLine = line;
  }
  flush();
  return ids;
}

/**
 * `next` (a freshly rendered region) with each D1's `database_id` line taken from `previous`
 * wherever both hold the same table (`d1_databases`, `env.staging.d1_databases`, …) and
 * binding. A binding `next` no longer holds loses its id with it.
 */
export function keepIds(previous: string, next: string): string {
  const kept = idLines(previous);
  const lines = next.split('\n');
  let table = '';
  let binding = '';
  let idIndex = -1;
  const apply = (): void => {
    const line = kept.get(`${table}\0${binding}`);
    if (idIndex !== -1 && line !== undefined) lines[idIndex] = line;
  };
  lines.forEach((line, index) => {
    const header = TABLE_HEADER.exec(line);
    if (header) {
      apply();
      table = header[1]!;
      binding = '';
      idIndex = -1;
      return;
    }
    const named = BINDING_LINE.exec(line);
    if (named) binding = named[1]!;
    else if (ID_LINE.test(line)) idIndex = index;
  });
  apply();
  return lines.join('\n');
}
