import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The scaffold's name for a database package, `@postgres/<db>`, as create-gco-app writes it. */
const PACKAGE_NAME = /^@postgres\/([a-z][a-z0-9_]*)$/;

/**
 * The database `local` and `status` reach: `DB_URL` when it is set, else the dev stack's database
 * for the package in `dbRoot`, as the scaffold's compose.yaml runs it. The package's name says which
 * database it is: `@postgres/<db>` is `<db>_dev` with role `app`, on `HOST_POSTGRES_<DB>_PORT` or 5432.
 * A package not named that way has no dev database to assume, so it is refused, naming `DB_URL`, and so
 * is an empty `DB_URL`, which never stands for the dev database.
 */
export function localUrl(dbRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  const set = env['DB_URL'];
  if (set === '') {
    throw new Error(
      "DB_URL is set but empty. Unset it for the dev stack's database, or set it to the database to migrate.",
    );
  }
  if (set !== undefined) return set;

  const manifest = path.join(dbRoot, 'package.json');
  let name: unknown;
  try {
    name = (JSON.parse(readFileSync(manifest, 'utf-8')) as { name?: unknown }).name;
  } catch {
    name = undefined;
  }
  const db = typeof name === 'string' ? PACKAGE_NAME.exec(name)?.[1] : undefined;
  if (!db) {
    throw new Error(
      `DB_URL is not set, and ${manifest} does not name a scaffolded database package (@postgres/<db>), ` +
        'so the dev database is unknown. Set DB_URL to the database to migrate.',
    );
  }
  const port = env[`HOST_POSTGRES_${db.toUpperCase()}_PORT`] || '5432';
  return `postgres://app:dev_password@localhost:${port}/${db}_dev?sslmode=disable`;
}
