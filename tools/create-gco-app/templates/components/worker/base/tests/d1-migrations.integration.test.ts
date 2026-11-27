import { applyMigrations, D1_BINDING_NAMES } from '@tests/helpers/test-env';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

/** The table wrangler records a D1 database's applied migrations in. */
const JOURNAL = 'd1_migrations';

/** Each D1 binding's own migrations, by its env name, read through their common shape. */
const migrationsOf = env.TEST_MIGRATIONS as Readonly<
  Record<string, readonly { readonly name: string; readonly queries: readonly string[] }[]>
>;

/** `name`'s database, its own migrations applied. */
const migrated = (name: string): Promise<D1Database> =>
  applyMigrations(name as Parameters<typeof applyMigrations>[0]);

/** Each table a migration list creates, by the name its `CREATE TABLE` gives. */
function tablesCreatedBy(
  migrations: readonly { readonly queries: readonly string[] }[],
): Set<string> {
  const created = /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?[`"[]?([A-Za-z0-9_]+)/gi;
  return new Set(
    migrations.flatMap(({ queries }) =>
      queries.flatMap((query) => [...query.matchAll(created)].map((match) => match[1]!)),
    ),
  );
}

/** The tables `db` holds, outside SQLite's and Cloudflare's own. */
async function tablesIn(db: D1Database): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'" +
        " AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'",
    )
    .all<{ name: string }>();
  return new Set(results.map(({ name }) => name));
}

describe.skipIf(D1_BINDING_NAMES.length === 0)('D1 migrations integration', () => {
  it.each(
    D1_BINDING_NAMES.map(
      (name) =>
        [
          name,
          migrationsOf[name]!.map((migration) => migration.name).join(', '),
          JOURNAL,
        ] as const,
    ),
  )('applies %s its own migrations (%s) in %s, each once', async (name) => {
    const db = await migrated(name);

    const { results } = await db
      .prepare(`SELECT name FROM ${JOURNAL} ORDER BY id`)
      .all<{ name: string }>();
    expect(results.map((row) => row.name)).toStrictEqual(
      migrationsOf[name]!.map((migration) => migration.name),
    );
  });

  it.each(D1_BINDING_NAMES)('leaves %s without another database’s tables', async (name) => {
    const db = await migrated(name);
    const own = tablesCreatedBy(migrationsOf[name]!);
    const held = await tablesIn(db);

    const others = D1_BINDING_NAMES.filter((other) => other !== name).flatMap((other) => [
      ...tablesCreatedBy(migrationsOf[other]!),
    ]);
    expect(others.filter((table) => !own.has(table) && held.has(table))).toStrictEqual([]);
  });

  it.each(D1_BINDING_NAMES)(
    'lists %s tables named like SQLite’s and Cloudflare’s',
    async (name) => {
      const db = await migrated(name);
      const lookalikes = ['_cfx_probe', 'sqliteX_probe'];
      await db.batch(lookalikes.map((table) => db.prepare(`CREATE TABLE ${table} (id INTEGER)`)));

      const held = await tablesIn(db);
      await db.batch(lookalikes.map((table) => db.prepare(`DROP TABLE ${table}`)));
      expect(lookalikes.filter((table) => !held.has(table))).toStrictEqual([]);
    },
  );
});
