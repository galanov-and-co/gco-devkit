import { readFile, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { stringify, parse } from 'smol-toml';

import { splitRegion } from '../../generated/region.js';

/**
 * Docstring header re-emitted after smol-toml rewrites strip all comments.
 *
 * Mirrors the head of `templates/databases/d1/wrangler.toml.eta` so a user
 * reading the rewritten file still understands its purpose. `<dbName>` is
 * interpolated from the caller.
 */
function buildHeaderComment(dbName: string): string {
  return [
    '# Migration-only wrangler.toml — do not add runtime bindings here.',
    '# Workers bind DB at runtime in their own wrangler.toml.',
    `# Run \`create-gco-app add schema ${dbName} <name> --type d1\` to add a schema.`,
    '',
    '',
  ].join('\n');
}

interface D1Binding {
  binding: string;
  database_name: string;
  database_id: string;
  migrations_dir: string;
  [key: string]: unknown;
}

interface WranglerConfig {
  d1_databases?: D1Binding[];
  env?: Record<string, { d1_databases?: D1Binding[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

function makeBinding(
  schemaName: string,
  dbName: string,
  envSuffix: string,
  database_name: string,
  database_id: string,
  migrations_table: unknown,
): D1Binding {
  return {
    binding: `DB_${schemaName.toUpperCase()}`,
    database_name: envSuffix ? `${dbName}-db-${envSuffix}` : database_name,
    database_id,
    migrations_dir: `./${schemaName}/migrations`,
    // One database, one journal: a schema's binding journals where the public binding does, wrangler's default when it sets none.
    ...(migrations_table === undefined ? {} : { migrations_table }),
  };
}

/**
 * Add a [[d1_databases]] binding for a new schema to an existing wrangler.toml.
 * Copies database_name/database_id, and migrations_table when set, from the existing public binding per environment.
 * If public binding values are still placeholders, uses them as-is.
 * No-op if the binding already exists.
 */
export async function addD1SchemaBinding(
  wranglerPath: string,
  schemaName: string,
  dbName: string,
): Promise<void> {
  const content = await readFile(wranglerPath, 'utf-8');
  const config = parse(content) as unknown as WranglerConfig;

  const bindingName = `DB_${schemaName.toUpperCase()}`;

  // Top-level bindings (local)
  const topBindings: D1Binding[] = config.d1_databases ?? [];
  if (!topBindings.some((b) => b.binding === bindingName)) {
    const publicBinding = topBindings.find((b) => b.binding === 'DB_PUBLIC');
    const database_name = publicBinding?.database_name ?? `${dbName}-db`;
    const database_id =
      publicBinding?.database_id ?? `placeholder-replace-with-${dbName}-actual-id`;
    topBindings.push(
      makeBinding(schemaName, dbName, '', database_name, database_id, publicBinding?.['migrations_table']),
    );
    config.d1_databases = topBindings;
  }

  // Env blocks (staging, production, etc.)
  if (config.env) {
    for (const [envName, envBlock] of Object.entries(config.env)) {
      const envBindings: D1Binding[] = envBlock.d1_databases ?? [];
      if (!envBindings.some((b) => b.binding === bindingName)) {
        const publicEnvBinding = envBindings.find((b) => b.binding === 'DB_PUBLIC');
        const database_name = publicEnvBinding?.database_name ?? `${dbName}-db-${envName}`;
        const database_id =
          publicEnvBinding?.database_id ?? 'placeholder-replace-with-actual-id';
        envBindings.push(
          makeBinding(schemaName, dbName, '', database_name, database_id, publicEnvBinding?.['migrations_table']),
        );
        config.env[envName] = { ...envBlock, d1_databases: envBindings };
      }
    }
  }

  // smol-toml strips comments on round-trip; re-emit the docstring header so
  // the rewritten file still self-documents (audit finding #40).
  const body = stringify(config);
  await writeFile(wranglerPath, `${buildHeaderComment(dbName)}${body}`, 'utf-8');
}

/** One key and its TOML value, as `add i18n` writes it. */
type Entry = readonly [key: string, value: string];

/** A `[table]` header line, its name trimmed; an array of tables (`[[...]]`) is not one. */
const HEADER = /^\s*\[([^[\]]+)\]\s*(?:#.*)?$/;
const ARRAY_HEADER = /^\s*\[\[([^\]]+)\]\]\s*(?:#.*)?$/;

interface Section {
  /** The table's dotted name, `''` for the top level. */
  readonly name: string;
  /** The header line's index, `-1` for the top level. */
  readonly header: number;
  /** The first line after the section's body. */
  readonly end: number;
}

/** Each table section of `lines`, the top level first, in file order. */
function sections(lines: readonly string[]): Section[] {
  const starts: { name: string; header: number }[] = [{ name: '', header: -1 }];
  lines.forEach((line, index) => {
    const header = ARRAY_HEADER.exec(line) ?? HEADER.exec(line);
    if (header) starts.push({ name: ARRAY_HEADER.test(line) ? `[${header[1]!.trim()}]` : header[1]!.trim(), header: index });
  });
  return starts.map((start, i) => ({ ...start, end: starts[i + 1]?.header ?? lines.length }));
}

/** The index of the last character of the string `delimiter` opened just before `from`, -1 when it does not close. */
function stringEnd(text: string, from: number, delimiter: string): number {
  for (let i = from; i < text.length; i += 1) {
    // A basic string's backslash escapes the next character; a literal string's is a backslash.
    if (delimiter.startsWith('"') && text[i] === '\\') i += 1;
    else if (text.startsWith(delimiter, i)) {
      let end = i + delimiter.length - 1;
      // A multi-line string's content may end in up to two of its quotes: `"""a"""""` holds `a""`.
      while (delimiter.length === 3 && end - i < 4 && text[end + 1] === delimiter[0]) end += 1;
      return end;
    }
  }
  return -1;
}

/**
 * An inline table's content, scanned from just after its `{` as TOML reads it: its comma-separated parts and the
 * index of the `}` that closes it, outside strings, arrays and nested tables. Undefined when it does not close in
 * `text`, or holds a comment before it does.
 */
function scanInline(text: string): { parts: string[]; end: number } | undefined {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === '"' || char === "'") {
      const delimiter = text.startsWith(char.repeat(3), i) ? char.repeat(3) : char;
      i = stringEnd(text, i + delimiter.length, delimiter);
      if (i === -1) return undefined;
    } else if (char === '#') return undefined;
    else if (char === '[' || char === '{') depth += 1;
    else if ((char === ']' || char === '}') && depth > 0) depth -= 1;
    else if (char === '}' || char === ']') {
      if (char === ']') return undefined;
      const last = text.slice(start, i).trim();
      return { parts: last === '' ? parts : [...parts, last], end: i };
    } else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return undefined;
}

/** The start of an inline table `key = { ...`. */
const INLINE_START = /^(\s*)([A-Za-z0-9_-]+)(\s*=\s*)\{(.*)$/;

interface InlineTable {
  readonly indent: string;
  readonly key: string;
  readonly equals: string;
  readonly parts: readonly string[];
  /** What follows the closing `}`: blanks and a comment, if any. */
  readonly rest: string;
}

/** `line` as an inline table `key = { ... }` that closes on it, with only a comment after; undefined otherwise. */
function inlineTable(line: string): InlineTable | undefined {
  const start = INLINE_START.exec(line);
  if (start === null) return undefined;
  const scanned = scanInline(start[4]!);
  if (scanned === undefined) return undefined;
  const rest = start[4]!.slice(scanned.end + 1);
  if (!/^\s*(?:#.*)?$/.test(rest)) return undefined;
  return { indent: start[1]!, key: start[2]!, equals: start[3]!, parts: scanned.parts, rest };
}

const KEY_LINE = /^(\s*)([A-Za-z0-9_-]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s#]+)(.*)$/;

/** `line`, the inline table `table`, with each of `entries` set by key; the line itself when none changes. */
function setInline(table: InlineTable, line: string, entries: readonly Entry[]): string {
  const { indent, key, equals, rest } = table;
  const parts = table.parts.map((part) => {
    const at = part.indexOf('=');
    return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as [string, string];
  });
  let changed = false;
  for (const [name, value] of entries) {
    const found = parts.find(([k]) => k === name);
    if (found === undefined) {
      parts.push([name, value]);
      changed = true;
    } else if (found[1] !== value) {
      found[1] = value;
      changed = true;
    }
  }
  if (!changed) return line;
  return `${indent}${key}${equals}{ ${parts.map(([k, v]) => `${k} = ${v}`).join(', ')} }${rest}`;
}

/** The last line of a section's body holding a key or value, or its header when it has none. */
function lastContent(lines: readonly string[], section: Section): number {
  for (let index = section.end - 1; index > section.header; index -= 1) {
    const line = lines[index]!.trim();
    if (line !== '' && !line.startsWith('#')) return index;
  }
  return section.header;
}

/**
 * Set `entries` in table `name` (`vars`, `env.staging.assets`, …) of `lines` by key, in the form the file holds it:
 * its own `[name]` section, or an inline `key = { ... }` in its parent. Returns `absent` when the file holds neither,
 * and `unreadable`, changing nothing, when it holds an inline table that does not close on its line.
 */
function setTable(lines: string[], name: string, entries: readonly Entry[]): 'set' | 'absent' | 'unreadable' {
  const all = sections(lines);
  const own = all.find((section) => section.name === name);
  if (own !== undefined) {
    let at = lastContent(lines, own);
    for (const [key, value] of entries) {
      const index = lines.findIndex((line, i) => i > own.header && i < own.end && KEY_LINE.exec(line)?.[2] === key);
      if (index === -1) {
        at += 1;
        lines.splice(at, 0, `${key} = ${value}`);
        // Every later section moved down a line; re-read before the next key.
        return setTable(lines, name, entries);
      }
      const [, indent, k, equals, , rest] = KEY_LINE.exec(lines[index]!)!;
      if (KEY_LINE.exec(lines[index]!)![4] !== value) lines[index] = `${indent}${k}${equals}${value}${rest}`;
    }
    return 'set';
  }
  const dot = name.lastIndexOf('.');
  const parentName = dot === -1 ? '' : name.slice(0, dot);
  const key = name.slice(dot + 1);
  const parent = all.find((section) => section.name === parentName)!;
  const index = lines.findIndex(
    (line, i) => i > parent.header && i < parent.end && INLINE_START.exec(line)?.[2] === key,
  );
  if (index === -1) return 'absent';
  const table = inlineTable(lines[index]!);
  if (table === undefined) return 'unreadable';
  lines[index] = setInline(table, lines[index]!, entries);
  return 'set';
}

/** The mode `catalogFor` reads with in a deployed environment: `production` there, `staging` in any other. */
function deployedMode(env: string): string {
  return env === 'production' ? 'production' : 'staging';
}

const TOP_ASSETS: readonly Entry[] = [
  ['directory', '"./public"'],
  ['binding', '"ASSETS"'],
];
const ENV_ASSETS: readonly Entry[] = [
  ['directory', '"./dist/assets"'],
  ['binding', '"ASSETS"'],
];
const TOP_VARS: readonly Entry[] = [['I18N_MODE', '"development"']];

/** The top-level tables `add i18n` writes where the file has none, each with the comment the template gives it. */
const TOP_BLOCKS: Record<'assets' | 'vars', readonly string[]> = {
  assets: [
    '# The compiled message catalogs (`public/_i18n/<locale>.json`), read by `catalogFor` through ASSETS.',
    '[assets]',
    ...TOP_ASSETS.map(([key, value]) => `${key} = ${value}`),
    '',
  ],
  vars: [
    '# The mode `catalogFor` reads with; each environment below sets its own (wrangler does not inherit vars).',
    '[vars]',
    ...TOP_VARS.map(([key, value]) => `${key} = ${value}`),
    '',
  ],
};

const ENV_ASSETS_COMMENT =
  '# A release ships dist/ alone: the build copies public/ (catalogs and .assetsignore) to dist/assets/.';

/** Where a new top-level table goes: before `[observability]`, else the first environment, else the end. */
function topInsertAt(lines: readonly string[]): number {
  const all = sections(lines);
  const anchor =
    all.find((section) => section.name === 'observability') ??
    all.find((section) => section.name.startsWith('env.') || section.name.startsWith('[env.'));
  return anchor === undefined ? lines.length : anchor.header;
}

/** A refusal of `file` for what it holds: by default, that `add i18n` sets its keys only where it can find them. */
function refuse(
  file: string,
  problem: string,
  reason = '`create-gco-app add i18n` sets its i18n keys only where it can find them',
): Error {
  return new Error(`${file} ${problem}: ${reason}.`);
}

/**
 * Refuse `text` when an `assets` entry, the top level's or an environment's, holds a `binding` or `directory` other
 * than the i18n part's: a worker has one assets entry, and `add i18n` does not take over the product's.
 */
function refuseOwnAssets(text: string, file: string, worker: string): void {
  let config: WranglerConfig;
  try {
    config = parse(text);
  } catch (error) {
    throw refuse(file, `does not parse as TOML (${(error as Error).message.split('\n')[0]})`);
  }
  const tables = [
    { where: 'the top level', table: config, entries: TOP_ASSETS },
    ...Object.keys(config.env ?? {}).map((env) => ({
      where: `[env.${env}]`,
      table: config.env?.[env],
      entries: ENV_ASSETS,
    })),
  ];
  for (const { where, table, entries } of tables) {
    const assets = table?.['assets'] as Record<string, unknown> | undefined;
    if (assets === undefined) continue;
    const own = entries.filter(([key, value]) => key in assets && JSON.stringify(assets[key]) !== value);
    if (own.length === 0) continue;
    throw refuse(
      file,
      `holds its own assets entry at ${where} (${own.map(([key]) => `${key} = ${JSON.stringify(assets[key])}`).join(', ')})`,
      `the i18n part reads its catalogs through ${entries.map(([key, value]) => `${key} = ${value}`).join(', ')} ` +
        "there, and a worker has one assets entry: serve the product's files from that entry, then run " +
        `\`create-gco-app add i18n ${worker}\` again`,
    );
  }
}

/**
 * A worker's `wrangler.toml` with the i18n part's keys set by key (RFC D4, decisions.md 19): `I18N_MODE` in the
 * top-level `vars` and in each `[env.X]` table's above the generated bindings region, and the `assets` entry of the
 * top level and of each such environment, in the form the file holds each table (its own section or an inline table),
 * every other key and comment kept. A table the file lacks is written as the template writes it. The generated
 * bindings region is never written. A file that does not parse with smol-toml is refused, and a `vars` or `assets`
 * inline table that does not close on its line is left as it is. The result is refused, naming `file`, when it does
 * not parse or when a value the product owns would read differently, and refused, naming the place, unless every key
 * holds its value at the top level and in every environment the file defines, wherever and however it defines it;
 * where that place holds an inline table left as it is, the refusal names the table. A refusal that asks for another
 * `add i18n` names `worker`.
 */
export function setI18nWranglerKeys(text: string, file: string, worker: string): string {
  const { before, region, after } = splitRegion(text, file);
  const lines = before.split('\n');
  // `before` ends with a line break: its last element is the empty text after it.
  const tail = lines.pop();
  const envs = [
    ...new Set(sections(lines).flatMap((section) => /^env\.([^.]+)$/.exec(section.name)?.[1] ?? [])),
  ];
  for (const sub of sections(lines)) {
    const env = /^\[?env\.([^.\]]+)/.exec(sub.name)?.[1];
    if (env !== undefined && !envs.includes(env)) {
      throw refuse(file, `has tables under env.${env} but no [env.${env}] table`);
    }
  }
  refuseOwnAssets(text, file, worker);
  /** The tables `setTable` cannot read, left as the file holds them. */
  const unreadable: string[] = [];
  /** Set `entries` in table `name` as `setTable` does, keeping a table it cannot read; false when it is absent. */
  const set = (name: string, entries: readonly Entry[]): boolean => {
    const outcome = setTable(lines, name, entries);
    if (outcome === 'unreadable') unreadable.push(name);
    return outcome !== 'absent';
  };
  for (const table of ['assets', 'vars'] as const) {
    if (!set(table, table === 'assets' ? TOP_ASSETS : TOP_VARS)) {
      lines.splice(topInsertAt(lines), 0, ...TOP_BLOCKS[table]);
    }
  }
  for (const env of envs) {
    const vars: readonly Entry[] = [['I18N_MODE', `"${deployedMode(env)}"`]];
    const added: string[] = [];
    if (!set(`env.${env}.vars`, vars)) added.push(`vars = { ${vars.map(([k, v]) => `${k} = ${v}`).join(', ')} }`);
    if (!set(`env.${env}.assets`, ENV_ASSETS)) {
      added.push(ENV_ASSETS_COMMENT, `assets = { ${ENV_ASSETS.map(([k, v]) => `${k} = ${v}`).join(', ')} }`);
    }
    if (added.length > 0) {
      const section = sections(lines).find((s) => s.name === `env.${env}`)!;
      lines.splice(lastContent(lines, section) + 1, 0, ...added);
    }
  }
  const result = `${lines.join('\n')}\n${tail ?? ''}${region}${after}`;
  let edited: WranglerConfig;
  try {
    edited = parse(result);
  } catch (error) {
    throw refuse(file, `does not parse as TOML after the edit (${(error as Error).message.split('\n')[0]})`);
  }
  assertProductValuesKept(text, edited, file);
  assertI18nKeys(edited, file, worker, unreadable);
  return result;
}

/**
 * Refuse the edited `config` unless every i18n key `setI18nWranglerKeys` sets holds its value. A place that lacks a
 * key and holds one of the `unreadable` tables is refused naming that table. A refusal names `worker` in the
 * `add i18n` to run again.
 */
function assertI18nKeys(config: WranglerConfig, file: string, worker: string, unreadable: readonly string[]): void {
  // Every environment the edited file defines, wherever and in whatever form it does: not only the `[env.X]`
  // tables above the bindings region that the edit sets.
  const envs = Object.keys(config.env ?? {});
  const tables: {
    where: string;
    prefix: string;
    table: Record<string, unknown> | undefined;
    mode: string;
    directory: string;
  }[] = [
    { where: 'the top level', prefix: '', table: config, mode: 'development', directory: './public' },
    ...envs.map((env) => ({
      where: `[env.${env}]`,
      prefix: `env.${env}.`,
      table: config.env?.[env],
      mode: deployedMode(env),
      directory: './dist/assets',
    })),
  ];
  for (const { where, prefix, table, mode, directory } of tables) {
    const vars = table?.['vars'] as Record<string, unknown> | undefined;
    const assets = table?.['assets'] as Record<string, unknown> | undefined;
    if (vars?.['I18N_MODE'] !== mode || assets?.['binding'] !== 'ASSETS' || assets['directory'] !== directory) {
      const inline = unreadable.find((name) => name === `${prefix}vars` || name === `${prefix}assets`);
      if (inline !== undefined) {
        throw refuse(
          file,
          `holds ${inline} as an inline table that does not close on its line`,
          `write it as its own [${inline}] section, then run \`create-gco-app add i18n ${worker}\` again`,
        );
      }
      throw refuse(
        file,
        `holds no I18N_MODE = "${mode}" and ASSETS assets entry at ${where} after the edit`,
        '`create-gco-app add i18n` sets them in the top-level table and in each `[env.<name>]` table above the ' +
          'generated bindings region: define the environment as an `[env.<name>]` table there, then run ' +
          `\`create-gco-app add i18n ${worker}\` again`,
      );
    }
  }
}

/** `config` without the keys `add i18n` owns, and without a `vars` or `assets` table they alone filled. */
function productValues(config: WranglerConfig): WranglerConfig {
  const strip = (table: Record<string, unknown>): Record<string, unknown> => {
    const copy = { ...table };
    for (const [name, keys] of [
      ['vars', ['I18N_MODE']],
      ['assets', ['binding', 'directory']],
    ] as const) {
      const own = copy[name];
      if (typeof own !== 'object' || own === null || Array.isArray(own)) continue;
      const kept = Object.fromEntries(Object.entries(own).filter(([key]) => !(keys as readonly string[]).includes(key)));
      if (Object.keys(kept).length === 0) delete copy[name];
      else copy[name] = kept;
    }
    return copy;
  };
  const top = strip(config);
  if (config.env !== undefined) {
    top['env'] = Object.fromEntries(Object.entries(config.env).map(([env, table]) => [env, strip(table)]));
  }
  return top;
}

/** The dotted paths at which `a` and `b` differ, `prefix` naming where they sit. */
function changedPaths(a: unknown, b: unknown, prefix: string): string[] {
  const isTable = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
  if (!isTable(a) || !isTable(b)) return isDeepStrictEqual(a, b) ? [] : [prefix];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
    changedPaths(a[key], b[key], prefix === '' ? key : `${prefix}.${key}`),
  );
}

/**
 * Refuse the edit of `before`, which parses, into `after` unless every value the product owns, every key but the i18n
 * part's, reads the same in both: a line the editor misreads is refused, never rewritten.
 */
function assertProductValuesKept(before: string, after: WranglerConfig, file: string): void {
  const changed = changedPaths(productValues(parse(before)), productValues(after), '');
  if (changed.length > 0) throw refuse(file, `holds the product's ${changed.join(', ')}, which the edit would change`);
}
