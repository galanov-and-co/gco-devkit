/**
 * The dev stack's Postgres database, as compose.yaml runs it: one source for the values the compose
 * service, the URLs its consumers read inside the compose network, and the Go service's Makefile
 * (which reaches it from the host) must agree on. Templates read these as `it.postgresDev`.
 */

/** The dev database's role, which compose's `POSTGRES_USER` creates. */
export const POSTGRES_DEV_USER = 'app';

/** The dev role's password, which compose's `POSTGRES_PASSWORD` sets. Dev stack only. */
export const POSTGRES_DEV_PASSWORD = 'dev_password';

/** The port Postgres listens on inside its container, and the host port's default. */
export const POSTGRES_PORT = 5432;

/** The Postgres database's dev DB name, `<name>_dev`. */
export function postgresDevDbName(dbName: string): string {
  return `${dbName}_dev`;
}

/** The env var naming the host port compose publishes the database on, `HOST_POSTGRES_<NAME>_PORT`. */
export function postgresHostPortVar(dbName: string): string {
  return `HOST_POSTGRES_${dbName.toUpperCase()}_PORT`;
}

/** The dev DB's URL at `host:port`. */
export function postgresDevUrl(dbName: string, host: string, port: string | number = POSTGRES_PORT): string {
  return `postgres://${POSTGRES_DEV_USER}:${POSTGRES_DEV_PASSWORD}@${host}:${port}/${postgresDevDbName(dbName)}?sslmode=disable`;
}

/**
 * The dev DB's URL from the host, as a Makefile value: the port is the host port variable's value
 * when it is set, else compose's default, so it follows the published port as compose does.
 */
export function postgresDevHostUrlForMake(dbName: string): string {
  return postgresDevUrl(dbName, 'localhost', `$(or $(${postgresHostPortVar(dbName)}),${POSTGRES_PORT})`);
}

/** The `it.postgresDev` helpers templates receive. */
export const postgresDev = {
  port: POSTGRES_PORT,
  hostPortVar: postgresHostPortVar,
  hostUrlForMake: postgresDevHostUrlForMake,
} as const;
