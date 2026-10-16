/**
 * Postgres schema names, and the files a Postgres database package holds per
 * schema before its first migration (portfolio/rules/postgres/schemas-and-migrations.md).
 */
import type { DatabaseType } from '../manifest/read.js';

/**
 * A database's first schema: a D1 database's is `public`; a Postgres database's
 * is named after the database, since a Postgres module never uses `public`.
 */
export function firstSchemaFor(type: DatabaseType, dbName: string): string {
  return type === 'postgres' ? dbName : 'public';
}

const VALID_SCHEMA_NAME = /^[a-z][a-z0-9_]*$/;

/** Postgres's longest identifier, in bytes (NAMEDATALEN - 1). */
const MAX_IDENTIFIER_LENGTH = 63;

/**
 * Postgres 18's keywords other than unreserved ones (`pg_get_keywords()`,
 * `catcode <> 'U'`). pg_dump quotes a schema so named, so its generated
 * `schema.sql` would differ from the scaffolded one, and every hand-written
 * statement would have to quote it.
 */
const QUOTED_KEYWORDS = new Set(
  (
    'all analyse analyze and any array as asc asymmetric authorization between bigint binary bit boolean both ' +
    'case cast char character check coalesce collate collation column concurrently constraint create cross ' +
    'current_catalog current_date current_role current_schema current_time current_timestamp current_user dec ' +
    'decimal default deferrable desc distinct do else end except exists extract false fetch float for foreign ' +
    'freeze from full grant greatest group grouping having ilike in initially inner inout int integer intersect ' +
    'interval into is isnull join json json_array json_arrayagg json_exists json_object json_objectagg ' +
    'json_query json_scalar json_serialize json_table json_value lateral leading least left like limit ' +
    'localtime localtimestamp merge_action national natural nchar none normalize not notnull null nullif ' +
    'numeric offset on only or order out outer overlaps overlay placing position precision primary real ' +
    'references returning right row select session_user setof similar smallint some substring symmetric ' +
    'system_user table tablesample then time timestamp to trailing treat trim true union unique user using ' +
    'values varchar variadic verbose when where window with xmlattributes xmlconcat xmlelement xmlexists ' +
    'xmlforest xmlnamespaces xmlparse xmlpi xmlroot xmlserialize xmltable'
  ).split(' '),
);

/**
 * JavaScript's reserved words in module (strict) code, plus `arguments` and
 * `eval`, which strict code cannot bind. `tables.ts` exports each schema as a
 * `const` named `drizzleSchemaConst(schema)`, so none can be one of these.
 */
const JS_RESERVED_WORDS = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum eval export ' +
    'extends false finally for function if implements import in instanceof interface let new null package ' +
    'private protected public return static super switch this throw true try typeof var void while with yield'
  ).split(' '),
);

/**
 * The names `tables.ts` imports or may import: every lower-case export of
 * `drizzle-orm/pg-core` (0.45, the catalog's), which `generate` imports the
 * column builders and helpers it uses from, and `drizzle-orm`'s `sql`. A schema
 * constant of one of these names would shadow the import.
 * `postgres-schemas.test.ts` pins the list against the module.
 */
export const DRIZZLE_IMPORT_NAMES: ReadonlySet<string> = new Set(
  (
    'alias bigint bigserial bit boolean char check cidr customType date decimal doublePrecision except ' +
    'exceptAll extractUsedTable foreignKey geometry getMaterializedViewConfig getTableConfig ' +
    'getViewConfig halfvec index inet integer intersect intersectAll interval isPgEnum ' +
    'isPgMaterializedView isPgSchema isPgSequence isPgView json jsonb line macaddr macaddr8 makePgArray ' +
    'numeric parsePgArray parsePgNestedArray pgEnum pgEnumObjectWithSchema pgEnumWithSchema ' +
    'pgMaterializedView pgMaterializedViewWithSchema pgPolicy pgRole pgSchema pgSequence ' +
    'pgSequenceWithSchema pgTable pgTableCreator pgTableWithSchema pgView pgViewWithSchema point ' +
    'primaryKey real serial smallint smallserial sparsevec text time timestamp union unionAll unique ' +
    'uniqueIndex uniqueKeyName uuid varchar vector withReplicas sql'
  ).split(' '),
);

/**
 * Refuse a name a Postgres module's schema cannot take: `public`, which no
 * module uses; a name Postgres reserves (`pg_*`) or must quote; anything but
 * lowercase letters, digits and underscores starting with a letter; and a name
 * whose `tables.ts` constant is a JavaScript reserved word, a name `tables.ts`
 * imports from Drizzle, or the constant of one of the database's
 * `existingSchemas` (`a1` and `a_1` are both `a1`).
 */
export function assertPostgresSchemaName(
  schemaName: string,
  dbName: string,
  existingSchemas: readonly string[] = [],
): void {
  if (schemaName === 'public') {
    throw new Error(
      `Postgres database "${dbName}" cannot take a schema named "public": each module owns a schema named ` +
        'after it, and none uses public. Name the schema after the module.',
    );
  }
  if (!VALID_SCHEMA_NAME.test(schemaName) || schemaName.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(
      `Schema name "${schemaName}" is invalid. Use lowercase letters, digits, and underscores; must start with ` +
        `a letter; at most ${MAX_IDENTIFIER_LENGTH} characters.`,
    );
  }
  if (schemaName.startsWith('pg_')) {
    throw new Error(`Schema name "${schemaName}" is invalid: Postgres reserves names starting with pg_.`);
  }
  if (QUOTED_KEYWORDS.has(schemaName)) {
    throw new Error(
      `Schema name "${schemaName}" is a Postgres keyword, which every statement would have to quote. ` +
        'Choose another name.',
    );
  }
  const constName = drizzleSchemaConst(schemaName);
  if (JS_RESERVED_WORDS.has(constName)) {
    throw new Error(
      `Schema name "${schemaName}" is refused: tables.ts would export it as \`${constName}\`, a JavaScript ` +
        'reserved word. Choose another name.',
    );
  }
  if (DRIZZLE_IMPORT_NAMES.has(constName)) {
    throw new Error(
      `Schema name "${schemaName}" is refused: tables.ts would export it as \`${constName}\`, a name it ` +
        'imports from drizzle-orm. Choose another name.',
    );
  }
  const clash = existingSchemas.find((s) => s !== schemaName && drizzleSchemaConst(s) === constName);
  if (clash !== undefined) {
    throw new Error(
      `Schema name "${schemaName}" is refused: tables.ts would export it as \`${constName}\`, the constant ` +
        `schema "${clash}" of database "${dbName}" already has. Choose another name.`,
    );
  }
}

/**
 * Database names must be valid identifiers. Workers derive their D1 binding
 * name as `DB_<NAME_UPPERCASE>` and Cloudflare wrangler.toml requires
 * `^[A-Z][A-Z0-9_]*$` for binding identifiers, so hyphens, leading digits and
 * other characters are refused and the rendered wrangler.toml is always valid.
 */
const VALID_DB_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * Refuse a database name before anything is written. A Postgres database's name
 * is also its first schema's (`firstSchemaFor`), so it must be a name that schema
 * can take.
 */
export function assertDatabaseName(type: DatabaseType, name: string): void {
  if (!VALID_DB_NAME.test(name)) {
    throw new Error(
      `Database name "${name}" is invalid. Use lowercase letters, digits, and underscores; must start with a letter.`,
    );
  }
  if (type !== 'postgres') return;
  try {
    assertPostgresSchemaName(firstSchemaFor(type, name), name);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Postgres database name "${name}" is refused: its first schema takes the same name. ${reason}`,
    );
  }
}

/**
 * drizzle-kit's name for a schema's `pgSchema` constant (its `camel` casing, the
 * `camelcase` package), for the names `assertPostgresSchemaName` accepts:
 * underscores drop and the character after them is upper-cased, as is the
 * character after a run of digits.
 */
export function drizzleSchemaConst(schemaName: string): string {
  if (schemaName.length === 1) return schemaName;
  return schemaName
    .replace(/_+([\p{Alpha}\p{N}_]|$)/gu, (_m, next: string) => next.toUpperCase())
    .replace(/\d+([\p{Alpha}\p{N}_]|$)/gu, (m) => m.toUpperCase());
}

/**
 * `tables.ts` as `postgres-migrate generate` writes it for schemas that hold no
 * table yet, so a scaffolded package passes `generate --check` before its first
 * migration.
 */
export function emptyTablesTs(schemas: readonly string[]): string {
  const lines = [...schemas].sort().map((s) => `export const ${drizzleSchemaConst(s)} = pgSchema("${s}");`);
  return (
    "// Generated by postgres-migrate generate from this package's migrations. Do not edit:\n" +
    '// add a migration, then run postgres-migrate generate.\n' +
    '\n' +
    "import { pgSchema } from 'drizzle-orm/pg-core';\n" +
    '\n' +
    `${lines.join('\n')}\n`
  );
}

/**
 * `tables.ts` with a new, empty schema, when the file is still what generate
 * writes for schemas with no table. Once a migration has added a table,
 * drizzle-kit lists the schemas that hold one first, in catalog order, which
 * the file does not record, so it returns undefined and the caller asks for a
 * generate run instead.
 */
export function addSchemaToTablesTs(
  current: string,
  schemas: readonly string[],
  schemaName: string,
): string | undefined {
  return current === emptyTablesTs(schemas) ? emptyTablesTs([...schemas, schemaName]) : undefined;
}
