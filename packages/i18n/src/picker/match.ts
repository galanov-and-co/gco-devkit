/**
 * The lean matcher: a browser's languages against a product's shipped set, read from the table `writeMatchTable`
 * writes at build time (`src/build/picker-table.ts`, which documents the format). It imports nothing, so a page
 * carries a few hundred bytes instead of the registry matcher's data. The parity test holds
 * `leanMatch(requested, writeMatchTable(declared)) ?? 'en'` equal to `match(requested, declared, { mode: 'production' })`.
 *
 * Production only: a table never declares a pseudo-locale.
 */

/** One table entry: the value for a bare request, the default script, and overrides by script, region or both. */
interface Entry {
  readonly values: ReadonlyMap<string, number | null>;
  /** The script read as no script; `undefined` when none is. */
  readonly script: string | undefined;
}

interface Table {
  readonly declared: readonly string[];
  readonly entries: ReadonlyMap<string, Entry>;
}

const HEAD = /^([a-z]+)(-?\d*)(!|[A-Z][a-z]{3})?$/;
const number = (value: string): number | null => (value === '' ? null : Number(value));

function parseTable(source: string): Table {
  const [declared = '', body = ''] = source.split('|');
  const entries = new Map<string, Entry>();
  for (const text of body.split(';')) {
    const [head = '', ...overrides] = text.split(',');
    const ref = head.indexOf('>');
    if (ref > 0) {
      const same = entries.get(head.slice(ref + 1));
      if (same !== undefined) entries.set(head.slice(0, ref), same);
      continue;
    }
    const [, language = '', value = '', script] = HEAD.exec(head) ?? [];
    const values = new Map<string, number | null>([['', number(value)]]);
    for (const override of overrides) {
      const colon = override.indexOf(':');
      values.set(override.slice(0, colon), number(override.slice(colon + 1)));
    }
    entries.set(language, { values, script: script === '!' ? undefined : (script ?? 'Latn') });
  }
  return { declared: declared.split(','), entries };
}

/** The table last parsed: a page matches against one table. */
let last: { readonly source: string; readonly table: Table } | undefined;

function tableOf(source: string): Table {
  if (last?.source !== source) last = { source, table: parseTable(source) };
  return last.table;
}

/** A tag's language, script and region, canonically cased, or `undefined` for a malformed tag (the registry's rule). */
function subtags(tag: string): [string, string | undefined, string | undefined] | undefined {
  const parts = tag.trim().split('-');
  if (!/^[a-z]{2,3}$/i.test(parts[0] ?? '')) return undefined;
  let i = 1;
  let script: string | undefined;
  let region: string | undefined;
  if (/^[a-z]{4}$/i.test(parts[i] ?? '')) {
    const s = parts[i] ?? '';
    script = s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
    i += 1;
  }
  if (/^(?:[a-z]{2}|\d{3})$/i.test(parts[i] ?? '')) {
    region = (parts[i] ?? '').toUpperCase();
    i += 1;
  }
  for (; i < parts.length; i += 1) {
    if (/^[0-9a-z]$/i.test(parts[i] ?? '')) break;
    if (!/^(?:[0-9a-z]{5,8}|\d[0-9a-z]{3})$/i.test(parts[i] ?? '')) return undefined;
  }
  if (parts.slice(i).some((part) => !/^[0-9a-z]{1,8}$/i.test(part))) return undefined;
  return [(parts[0] ?? '').toLowerCase(), script, region];
}

/** The region the data never names: a request's region without a key of its own reads its row's `ZZ`. */
const ANY_REGION = 'ZZ';

/**
 * The entry's value for a script and region. The script picks a row: none or the default script the bare row, a listed
 * script its own, any other the `*` row (no hit without one). The region then picks `row-REGION`, else `row-ZZ`, else
 * the row's own value; the bare row's keys are the region alone.
 */
function lookup(entry: Entry, script: string | undefined, region: string | undefined): number | null | undefined {
  const { values } = entry;
  const row =
    script === undefined || script === entry.script ? '' : values.has(script) ? script : values.has('*') ? '*' : undefined;
  if (row === undefined) return null;
  if (region !== undefined) {
    for (const key of row === '' ? [region, ANY_REGION] : [`${row}-${region}`, `${row}-${ANY_REGION}`]) {
      if (values.has(key)) return values.get(key);
    }
  }
  return values.get(row);
}

/**
 * The shipped tag to offer for a browser's languages, most preferred first, or `undefined` when none matches: never a
 * default `en`, so an offer never fires on a fallback.
 *
 * @param requested - the browser's tags in preference order (`navigator.languages`).
 * @param table - the table `writeMatchTable` wrote for the shipped set.
 */
export function leanMatch(requested: readonly string[], table: string): string | undefined {
  const { declared, entries } = tableOf(table);
  let across: string | undefined;
  for (const tag of requested) {
    const parsed = subtags(tag);
    const entry = parsed === undefined ? undefined : entries.get(parsed[0]);
    if (parsed === undefined || entry === undefined) continue;
    const value = lookup(entry, parsed[1], parsed[2]);
    if (value === null || value === undefined) continue;
    if (value >= 0) return declared[value];
    across ??= declared[-1 - value];
  }
  return across;
}
