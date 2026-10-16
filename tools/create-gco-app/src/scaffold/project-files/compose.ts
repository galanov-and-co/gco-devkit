import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../../engine/template.js';
import type { DatabaseResource } from '../../manifest/read.js';

async function readComposeDoc(filePath: string): Promise<yaml.Document> {
  if (existsSync(filePath)) {
    const content = await readFile(filePath, 'utf-8');
    return yaml.parseDocument(content);
  }
  return yaml.parseDocument('services:\n');
}

function ensureServicesMap(doc: yaml.Document): yaml.YAMLMap {
  let services = doc.get('services');
  if (!services || !(services instanceof yaml.YAMLMap)) {
    doc.set('services', new yaml.YAMLMap());
    services = doc.get('services');
  }
  return services as yaml.YAMLMap;
}

function ensureVolumesMap(doc: yaml.Document): yaml.YAMLMap {
  let volumes = doc.get('volumes');
  if (!volumes || !(volumes instanceof yaml.YAMLMap)) {
    doc.set('volumes', new yaml.YAMLMap());
    volumes = doc.get('volumes');
  }
  return volumes as yaml.YAMLMap;
}

/**
 * The BuildKit secret every pnpm-installing image build mounts as its `~/.npmrc`.
 *
 * A `docker build` sees neither the runner's `~/.npmrc` nor any Actions secret, but the
 * lockfile pins every `@galanov-and-co/*` tarball to npm.pkg.github.com — so without this
 * the in-image `pnpm install --frozen-lockfile` is anonymous and 401s.
 *
 * `NPMRC_PATH` is a cross-repo contract with gco-devkit's `gco-e2e-ci.yml`, which sets it
 * on `pnpm stack:up` to `NPM_CONFIG_USERCONFIG`: the `$RUNNER_TEMP` file setup-node-pnpm
 * writes the PACKAGES_READ_TOKEN org secret to. CI never writes `$HOME/.npmrc`, and the
 * fleet scrubs `/root/.npmrc`. Unset, it falls back to `$HOME/.npmrc`: a developer's
 * machine, already authenticated or they could not have installed the repo.
 */
const NPMRC_SECRET = 'npmrc';

/** Build config for a service whose image runs `pnpm install`. */
function buildWithNpmrcSecret(
  build: Record<string, unknown>,
): Record<string, unknown> {
  return { ...build, secrets: [NPMRC_SECRET] };
}

function ensureSecretsMap(doc: yaml.Document): yaml.YAMLMap {
  let secrets = doc.get('secrets');
  if (!secrets || !(secrets instanceof yaml.YAMLMap)) {
    doc.set('secrets', new yaml.YAMLMap());
    secrets = doc.get('secrets');
  }
  return secrets as yaml.YAMLMap;
}

/** Declare the `npmrc` build secret once, at the top level of compose.yaml. */
function ensureNpmrcSecret(doc: yaml.Document): void {
  const secrets = ensureSecretsMap(doc);
  if (secrets.has(NPMRC_SECRET)) return;
  secrets.add(
    new yaml.Pair(
      new yaml.Scalar(NPMRC_SECRET),
      toNode({ file: '${NPMRC_PATH:-${HOME}/.npmrc}' }),
    ),
  );
}

function getMapKey(pair: yaml.Pair): string {
  if (pair.key instanceof yaml.Scalar) return String(pair.key.value);
  return String(pair.key);
}

function serviceKeyExists(map: yaml.YAMLMap, key: string): boolean {
  return map.items.some((pair) => getMapKey(pair) === key);
}

/** Convert a plain JS object to a yaml Document's content node */
function toNode(value: unknown): yaml.Node {
  const doc = yaml.parseDocument(yaml.stringify(value));
  return doc.contents as yaml.Node;
}

/**
 * Serialise a compose Document without line wrapping.
 *
 * `lineWidth: 0` disables wrapping so long single-line strings like the
 * Traefik constraint
 * `Label(\`com.docker.compose.project\`,\`${COMPOSE_PROJECT_NAME}\`)` —
 * which exceed the yaml lib's 80-char default — stay on one line. Wrapping
 * inserts a literal `\\\n` continuation that future YAML tooling may flag.
 */
function serializeComposeDoc(doc: yaml.Document): string {
  return doc.toString({ lineWidth: 0 });
}

/** Compose service key — `<type>-<name>` (uniform across types). */
function serviceKeyFor(component: Component): string {
  return `${component.type}-${component.name}`;
}

/** Per-postgres dev DB name. */
function postgresDevDbName(dbName: string): string {
  return `${dbName}_dev`;
}

/** Per-postgres container service key. */
function postgresServiceKeyFor(dbName: string): string {
  return `postgres-${dbName}`;
}

/** Per-postgres dev DB URL inside the compose network. */
function postgresDevUrl(dbName: string): string {
  return `postgres://app:dev_password@${postgresServiceKeyFor(dbName)}:5432/${postgresDevDbName(dbName)}?sslmode=disable`;
}

/**
 * Where a Go service's dev stack mounts its secret files. The service reads
 * each secret from a file named for it (`pkg/secrets`), at `/run/secrets` on
 * the hub; `SECRETS_DIR` points it here instead.
 */
const GO_DEV_SECRETS_DIR = '/run/dev-secrets';

/** The top-level compose config holding a Go service's dev `PRIMARY_DB_URL`. */
function primaryDbUrlConfigKey(serviceKey: string): string {
  return `${serviceKey}-primary-db-url`;
}

function ensureConfigsMap(doc: yaml.Document): yaml.YAMLMap {
  let configs = doc.get('configs');
  if (!configs || !(configs instanceof yaml.YAMLMap)) {
    doc.set('configs', new yaml.YAMLMap());
    configs = doc.get('configs');
  }
  return configs as yaml.YAMLMap;
}

/**
 * Declare, or with no bound postgres remove, the top-level config a Go
 * service's `PRIMARY_DB_URL` secret file is mounted from. Its content is the
 * dev database's URL, which is no secret: the dev password is in this file
 * already, on the postgres service.
 */
function syncPrimaryDbUrlConfig(
  doc: yaml.Document,
  serviceKey: string,
  boundPostgres: DatabaseResource | undefined,
): void {
  const key = primaryDbUrlConfigKey(serviceKey);
  if (!boundPostgres) {
    const configs = doc.get('configs');
    if (configs instanceof yaml.YAMLMap) {
      configs.delete(key);
      if (configs.items.length === 0) doc.delete('configs');
    }
    return;
  }
  ensureConfigsMap(doc).set(key, toNode({ content: postgresDevUrl(boundPostgres.name) }));
}

/**
 * The watch rules for the product's i18n inputs. A frontend or Worker image runs `gco-i18n sync` at build, so the
 * container reads `i18n/` and `.gco.spec.json` from its image, never the host: a change to either rebuilds it.
 */
const I18N_REBUILD_WATCH = [
  { action: 'rebuild', path: './i18n' },
  { action: 'rebuild', path: './.gco.spec.json' },
] as const;

/**
 * A frontend's Traefik rule matches its Astro `base`: a product's sole frontend serves at the root, and from two
 * on each serves under `/<name>` (`templates/components/frontend/astro.config.ts.eta`). `priority=1` keeps the
 * root rule below every `/api` and `/edge` router.
 */
function frontendRouterRule(name: string, sole: boolean): string {
  return `Host(\`localhost\`) && PathPrefix(\`/${sole ? '' : name}\`)`;
}

function frontendRouterLabel(routerKey: string, rule: string): string {
  return `traefik.http.routers.${routerKey}.rule=${rule}`;
}

/**
 * Called on the 1 → 2 transition only: move the frontend that was rendered as the sole one off the root, as
 * `rebaseSiblingFrontends` in `add.ts` moves its `base`. Only a label still holding the generated root rule is
 * rewritten; an edited one is left alone, and its service key is returned so `add` can say so.
 */
function rebaseSoleFrontendRouters(services: yaml.YAMLMap): string[] {
  const kept: string[] = [];
  for (const key of findServicesByPrefix(services, 'frontend-')) {
    const labels = services.getIn([key, 'labels']);
    const name = key.slice('frontend-'.length);
    const rootLabel = frontendRouterLabel(key, frontendRouterRule(name, true));
    const prefixLabel = frontendRouterLabel(key, frontendRouterRule(name, false));
    const items = yaml.isSeq(labels) ? labels.items : [];
    const at = items.findIndex((item) => yaml.isScalar(item) && item.value === rootLabel);
    if (at >= 0 && yaml.isSeq(labels)) labels.set(at, prefixLabel);
    else if (!items.some((item) => yaml.isScalar(item) && item.value === prefixLabel)) kept.push(key);
  }
  return kept;
}

function buildFrontendService(component: Component, sole: boolean): Record<string, unknown> {
  const routerKey = serviceKeyFor(component);
  return {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${component.path}/Dockerfile`,
      target: 'dev',
    }),
    labels: [
      'traefik.enable=true',
      frontendRouterLabel(routerKey, frontendRouterRule(component.name, sole)),
      `traefik.http.routers.${routerKey}.priority=1`,
      `traefik.http.services.${routerKey}.loadbalancer.server.port=4321`,
    ],
    develop: {
      watch: [
        {
          action: 'sync',
          path: `./${component.path}/src`,
          target: `/app/${component.path}/src`,
          ignore: ['node_modules/'],
        },
        {
          action: 'rebuild',
          path: `./${component.path}/package.json`,
        },
        ...I18N_REBUILD_WATCH,
      ],
    },
  };
}

function buildWorkerService(
  component: Component,
  d1ReadyKey: string | undefined,
): Record<string, unknown> {
  const routerKey = serviceKeyFor(component);
  // A workerd process owns its complete Miniflare SQLite state directory.
  // Sharing it makes concurrent workers corrupt/lock each other, even when
  // they bind different D1 databases.
  const persistMount = `wrangler-state-${component.name}:/app/edge/.wrangler`;
  const service: Record<string, unknown> = {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${component.path}/Dockerfile`,
      target: 'dev',
    }),
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${routerKey}.rule=PathPrefix(\`/edge/${component.name}\`)`,
      `traefik.http.services.${routerKey}.loadbalancer.server.port=8787`,
    ],
    // `docker compose up --wait` only waits for a container to start unless
    // it has a healthcheck. Wrangler starts asynchronously, so without this
    // the live e2e smoke test can reach Traefik before the Worker accepts its
    // own `/edge/<name>/health` route.
    healthcheck: {
      test: [
        'CMD',
        'node',
        '-e',
        `fetch('http://127.0.0.1:8787/edge/${component.name}/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))`,
      ],
      interval: '5s',
      timeout: '3s',
      retries: 12,
      start_period: '10s',
    },
    volumes: [persistMount],
    develop: {
      watch: [
        {
          action: 'sync',
          path: `./${component.path}/src`,
          target: `/app/${component.path}/src`,
        },
        {
          action: 'rebuild',
          path: `./${component.path}/package.json`,
        },
        ...I18N_REBUILD_WATCH,
      ],
    },
  };

  if (d1ReadyKey) {
    service['depends_on'] = { [d1ReadyKey]: { condition: 'service_completed_successfully' } };
  }

  return service;
}

/** Add per-worker D1 migrations: each state volume is mutated by one init chain. */
function ensureWorkerD1Migrations(
  services: yaml.YAMLMap,
  volumes: yaml.YAMLMap,
  component: Component,
  allDatabases: DatabaseResource[],
): string | undefined {
  const databases = (component.databases ?? [])
    .map((name) => allDatabases.find((db) => db.type === 'd1' && db.name === name))
    .filter((db): db is DatabaseResource => db !== undefined);
  const stateVolume = `wrangler-state-${component.name}`;
  if (!serviceKeyExists(volumes, stateVolume)) {
    volumes.add(new yaml.Pair(new yaml.Scalar(stateVolume), new yaml.Scalar(null)));
  }
  if (databases.length === 0) return undefined;

  let previous: string | undefined;
  for (const db of databases) {
    const key = `worker-d1-migrate-${component.name}-${db.name}`;
    if (!serviceKeyExists(services, key)) {
      services.add(new yaml.Pair(new yaml.Scalar(key), toNode(buildD1MigrateService(db, previous, stateVolume))));
    }
    previous = key;
  }
  const readyKey = `worker-d1-ready-${component.name}`;
  const ready = buildMigrateBarrierService(databases.map((db) => `worker-d1-migrate-${component.name}-${db.name}`));
  const index = services.items.findIndex((pair) => getMapKey(pair) === readyKey);
  if (index >= 0) services.items[index] = new yaml.Pair(new yaml.Scalar(readyKey), toNode(ready));
  else services.add(new yaml.Pair(new yaml.Scalar(readyKey), toNode(ready)));
  return readyKey;
}

interface BackendServiceOptions {
  component: Component;
  hasMigrateReady: boolean;
  boundPostgres: DatabaseResource | undefined;
}

function buildBackendService({
  component,
  hasMigrateReady,
  boundPostgres,
}: BackendServiceOptions): Record<string, unknown> {
  const routerKey = serviceKeyFor(component);
  const service: Record<string, unknown> = {
    build: {
      // Go services have a local build context (no monorepo / pnpm filter
      // dependency). OpenAPI specs flow in via the volume mount below.
      context: `./${component.path}`,
      dockerfile: 'Dockerfile',
      target: 'dev',
    },
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${routerKey}.rule=PathPrefix(\`/api/${component.name}\`)`,
      `traefik.http.services.${routerKey}.loadbalancer.server.port=8080`,
    ],
    volumes: ['./packages/openapi:/packages/openapi:ro'],
    healthcheck: {
      // The image's own `healthcheck` command (on PATH in every stage, dev
      // included): the process-only probe of the root /health the hub runs
      // too. The routed /api/<name>/health sits under MAX_IN_FLIGHT, so a
      // probe there would be refused while the service is merely busy.
      test: ['CMD', 'healthcheck'],
      interval: '10s',
      timeout: '5s',
      retries: 5,
      start_period: '30s',
    },
    restart: 'on-failure',
    develop: {
      watch: [
        {
          action: 'sync+restart',
          path: `./${component.path}`,
          target: '/app',
          ignore: ['**/*_test.go'],
        },
        {
          action: 'rebuild',
          path: `./${component.path}/go.mod`,
        },
      ],
    },
  };

  if (boundPostgres) {
    // The database URL reaches the service as a secret file, as on the hub:
    // `PRIMARY_DB_URL` under SECRETS_DIR, from a top-level config
    // (`syncPrimaryDbUrlConfig`). The dev stack has one Postgres, so it sets
    // no `READ_REPLICA_DB_URL` and both handles share the one pool.
    service['environment'] = { SECRETS_DIR: GO_DEV_SECRETS_DIR };
    service['configs'] = [
      {
        source: primaryDbUrlConfigKey(routerKey),
        target: `${GO_DEV_SECRETS_DIR}/PRIMARY_DB_URL`,
      },
    ];
    service['depends_on'] = hasMigrateReady
      ? { 'migrate-ready': { condition: 'service_completed_successfully' } }
      : { [postgresServiceKeyFor(boundPostgres.name)]: { condition: 'service_healthy' } };
  } else if (hasMigrateReady) {
    // Stateless go that boots after any existing migrations (unrelated DBs).
    service['depends_on'] = { 'migrate-ready': { condition: 'service_completed_successfully' } };
  }

  return service;
}

function buildMigrateBarrierService(migrationServiceNames: string[]): Record<string, unknown> {
  const dependsOn: Record<string, unknown> = {};
  for (const name of migrationServiceNames) {
    dependsOn[name] = { condition: 'service_completed_successfully' };
  }
  return {
    image: 'busybox',
    command: 'echo "all migrations complete"',
    depends_on: dependsOn,
  };
}

/**
 * Return true if a service node is an application service that needs to wait
 * for the shared `migrate-ready` barrier.
 *
 * Workers are deliberately NOT matched here. Each worker owns its own
 * `wrangler-state-<name>` volume and its own `worker-d1-migrate-*` chain
 * (`ensureWorkerD1Migrations`), so it depends on `worker-d1-ready-<name>`
 * rather than on the barrier — and it must not be gated behind an unrelated
 * postgres migration.
 */
function isAppServiceNeedingMigrations(serviceNode: yaml.YAMLMap): boolean {
  // Go backend with a bound postgres: mounts its PRIMARY_DB_URL secret file.
  const configs = serviceNode.get('configs');
  if (!(configs instanceof yaml.YAMLSeq)) return false;
  return configs.items.some(
    (item) =>
      item instanceof yaml.YAMLMap && item.get('target') === `${GO_DEV_SECRETS_DIR}/PRIMARY_DB_URL`,
  );
}

/**
 * Create `migrate-ready` with the given migrate key if it doesn't exist yet,
 * or add the key to an existing `migrate-ready.depends_on`.
 */
function ensureMigrateBarrier(services: yaml.YAMLMap, migrateKey: string): void {
  if (!serviceKeyExists(services, 'migrate-ready')) {
    services.add(new yaml.Pair(
      new yaml.Scalar('migrate-ready'),
      toNode(buildMigrateBarrierService([migrateKey])),
    ));
  } else {
    const barrierPair = services.items.find((p) => getMapKey(p) === 'migrate-ready');
    if (!barrierPair) return;
    const barrierNode = barrierPair.value as yaml.YAMLMap;
    let dependsOn = barrierNode.get('depends_on') as yaml.YAMLMap;
    if (!dependsOn || !(dependsOn instanceof yaml.YAMLMap)) {
      barrierNode.set('depends_on', new yaml.YAMLMap());
      dependsOn = barrierNode.get('depends_on') as yaml.YAMLMap;
    }
    if (!serviceKeyExists(dependsOn, migrateKey)) {
      dependsOn.add(new yaml.Pair(
        new yaml.Scalar(migrateKey),
        toNode({ condition: 'service_completed_successfully' }),
      ));
    }
  }
}

/**
 * After `migrate-ready` is created for the first time, update all existing
 * application services (workers, go backends) to depend on it.
 */
function addMigrateReadyToAppServices(services: yaml.YAMLMap): void {
  for (const pair of services.items) {
    const serviceKey = getMapKey(pair);
    if (
      serviceKey.startsWith('worker-d1-migrate-') ||
      serviceKey.startsWith('worker-d1-ready-') ||
      serviceKey.startsWith('postgres-migrate-') ||
      serviceKey.startsWith('schemas-') ||
      serviceKey.startsWith('postgres-') || // per-DB postgres containers
      serviceKey === 'migrate-ready' ||
      serviceKey === 'traefik'
    ) continue;

    const serviceNode = pair.value;
    if (!(serviceNode instanceof yaml.YAMLMap)) continue;
    if (!isAppServiceNeedingMigrations(serviceNode)) continue;

    let dependsOn = serviceNode.get('depends_on') as yaml.YAMLMap;
    if (!dependsOn || !(dependsOn instanceof yaml.YAMLMap)) {
      serviceNode.set('depends_on', new yaml.YAMLMap());
      dependsOn = serviceNode.get('depends_on') as yaml.YAMLMap;
    }
    if (!serviceKeyExists(dependsOn, 'migrate-ready')) {
      dependsOn.add(new yaml.Pair(
        new yaml.Scalar('migrate-ready'),
        toNode({ condition: 'service_completed_successfully' }),
      ));
    }
  }
}

function buildD1MigrateService(
  db: DatabaseResource,
  previousD1MigrateKey: string | undefined,
  // Required, with no default: the only correct value is the owning worker's
  // own `wrangler-state-<worker>` volume. A default would silently resurrect
  // the shared-volume chain that `updateComposeForDatabase` no longer emits.
  stateVolume: string,
): Record<string, unknown> {
  const service: Record<string, unknown> = {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${db.path}/Dockerfile`,
    }),
    // This chain has exclusive ownership of its Miniflare SQLite state dir.
    volumes: [`${stateVolume}:/app/edge/.wrangler`],
  };
  if (previousD1MigrateKey) {
    service['depends_on'] = {
      [previousD1MigrateKey]: { condition: 'service_completed_successfully' },
    };
  }
  return service;
}

/** The one-shot service that creates a Postgres database's schemas. */
function postgresSchemasServiceKeyFor(dbName: string): string {
  // Outside the `postgres-` prefix, which marks a database container (`existingPostgresContainerKeys`).
  return `schemas-${dbName}`;
}

function postgresMigrateServiceKeyFor(dbName: string): string {
  return `postgres-migrate-${dbName}`;
}

/** The top-level compose config holding a migration job's dev `MIGRATION_DB_URL`. */
function migrationDbUrlConfigKey(dbName: string): string {
  return `${postgresMigrateServiceKeyFor(dbName)}-migration-db-url`;
}

/**
 * Create each schema the manifest declares, as the hub's converge does before a
 * migration job runs: a migration never creates its schema, and goose keeps its
 * version table inside it. It runs on every `up`, so a schema added to a project
 * whose volume already holds data is created too, which an init script, run on an
 * empty volume only, would miss.
 */
function buildPostgresSchemasService(db: DatabaseResource): Record<string, unknown> {
  const statements = db.schemas.map((schema) => `CREATE SCHEMA IF NOT EXISTS ${schema};`).join(' ');
  return {
    image: 'postgres:17-alpine',
    command: ['psql', postgresDevUrl(db.name), '-v', 'ON_ERROR_STOP=1', '-c', statements],
    depends_on: {
      [postgresServiceKeyFor(db.name)]: { condition: 'service_healthy' },
    },
  };
}

/**
 * The database package's migration image, run as the deployer runs it: its
 * entrypoint is `postgres-migrate up`, the schemas come as `--schemas`, and the
 * URL as the `MIGRATION_DB_URL` secret file.
 */
function buildPostgresMigrateService(db: DatabaseResource): Record<string, unknown> {
  return {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${db.path}/Dockerfile`,
    }),
    command: ['--schemas', db.schemas.join(',')],
    configs: [
      {
        source: migrationDbUrlConfigKey(db.name),
        target: '/run/secrets/MIGRATION_DB_URL',
      },
    ],
    depends_on: {
      [postgresSchemasServiceKeyFor(db.name)]: { condition: 'service_completed_successfully' },
    },
  };
}

/**
 * Write a Postgres database's schema services: `schemas-<db>` and
 * `postgres-migrate-<db>`, each re-emitted from the manifest's schema list, and
 * the migration job's `MIGRATION_DB_URL` config. Its content is the dev
 * database's URL, which is no secret: the dev password is in this file already.
 */
function setPostgresSchemaServices(doc: yaml.Document, services: yaml.YAMLMap, db: DatabaseResource): void {
  services.set(postgresSchemasServiceKeyFor(db.name), toNode(buildPostgresSchemasService(db)));
  services.set(postgresMigrateServiceKeyFor(db.name), toNode(buildPostgresMigrateService(db)));
  ensureConfigsMap(doc).set(migrationDbUrlConfigKey(db.name), toNode({ content: postgresDevUrl(db.name) }));
}

/**
 * Re-emit a Postgres database's schema services after a schema was added, so
 * the next `up` creates it and migrates it.
 */
export async function updateComposeForSchemas(projectRoot: string, db: DatabaseResource): Promise<void> {
  if (db.type !== 'postgres') return;
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  setPostgresSchemaServices(doc, ensureServicesMap(doc), db);
  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
}

/** Return all service keys that start with a given prefix. */
function findServicesByPrefix(services: yaml.YAMLMap, prefix: string): string[] {
  return services.items
    .map((pair) => getMapKey(pair))
    .filter((key) => key.startsWith(prefix));
}

/** Per-postgres-container service keys already present in the compose doc. */
function existingPostgresContainerKeys(services: yaml.YAMLMap): string[] {
  return services.items
    .map((pair) => getMapKey(pair))
    .filter((key) => key.startsWith('postgres-') && !key.startsWith('postgres-migrate-'));
}

/**
 * Per-DB postgres container. Each `postgres:*` resource gets its own
 * container (`postgres-<name>`), its own DB (`<name>_dev`), its own named
 * volume (`pgdata-<name>-dev`), and a `${HOST_POSTGRES_<NAME>_PORT}` host port.
 *
 * The host-port default is offset per DB (`5432`, `5433`, …) so a bare
 * `docker compose up` with multiple postgres containers doesn't collide (F5).
 * The container-internal port stays `5432`. `dbIndex` is the stable 0-based
 * position of this DB among postgres containers (existing count at call time).
 */
function ensurePostgresServiceFor(
  services: yaml.YAMLMap,
  volumes: yaml.YAMLMap,
  db: DatabaseResource,
  dbIndex: number,
): void {
  const serviceKey = postgresServiceKeyFor(db.name);
  const volumeKey = `pgdata-${db.name}-dev`;
  const dbName = postgresDevDbName(db.name);
  const portVar = `HOST_POSTGRES_${db.name.toUpperCase()}_PORT`;
  const hostPortDefault = 5432 + dbIndex;

  if (!serviceKeyExists(volumes, volumeKey)) {
    volumes.add(new yaml.Pair(new yaml.Scalar(volumeKey), new yaml.Scalar(null)));
  }

  if (serviceKeyExists(services, serviceKey)) return;

  const postgresService = {
    image: 'postgres:17-alpine',
    ports: [`\${${portVar}:-${hostPortDefault}}:5432`],
    environment: {
      POSTGRES_DB: dbName,
      POSTGRES_USER: 'app',
      POSTGRES_PASSWORD: 'dev_password',
    },
    volumes: [`${volumeKey}:/var/lib/postgresql/data`],
    healthcheck: {
      test: ['CMD-SHELL', `pg_isready -U app -d ${dbName}`],
      interval: '5s',
      timeout: '3s',
      retries: 5,
    },
  };
  services.add(new yaml.Pair(new yaml.Scalar(serviceKey), toNode(postgresService)));
}

/**
 * Update compose.yaml for the given component.
 * All services live in a single compose.yaml — no separate edge/server files.
 *
 * `allDatabases` is the project's full DB list (post-add). Component-side
 * binding (theme C/E) reads `component.databases` and resolves each name
 * against this list to drive the go side's `PRIMARY_DB_URL` secret file.
 *
 * Returns the frontend service whose edited router rule a 1 → 2 transition left alone: empty on every other add.
 */
export async function updateCompose(
  projectRoot: string,
  component: Component,
  allDatabases: DatabaseResource[] = [],
): Promise<{ keptRouterRules: string[] }> {
  let keptRouterRules: string[] = [];
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);
  ensureNpmrcSecret(doc);

  const serviceKey = serviceKeyFor(component);

  switch (component.type) {
    case 'frontend': {
      if (!serviceKeyExists(services, serviceKey)) {
        const prior = findServicesByPrefix(services, 'frontend-').length;
        const sole = prior === 0;
        // Only 1 → 2 moves a frontend off the root, as `rebaseSiblingFrontends` re-renders only then.
        if (prior === 1) keptRouterRules = rebaseSoleFrontendRouters(services);
        services.add(
          new yaml.Pair(new yaml.Scalar(serviceKey), toNode(buildFrontendService(component, sole))),
        );
      }
      break;
    }

    case 'worker': {
      if (!serviceKeyExists(services, serviceKey)) {
        // Postgres only: D1 migrations are per-worker and never join the
        // shared barrier (`ensureWorkerD1Migrations`).
        const allMigrateKeys = findServicesByPrefix(services, 'postgres-migrate-');
        if (allMigrateKeys.length > 0) {
          for (const key of allMigrateKeys) {
            ensureMigrateBarrier(services, key);
          }
        }
        const d1ReadyKey = ensureWorkerD1Migrations(services, volumes, component, allDatabases);
        services.add(
          new yaml.Pair(
            new yaml.Scalar(serviceKey),
            toNode(buildWorkerService(component, d1ReadyKey)),
          ),
        );
      }
      break;
    }

    case 'go': {
      // Theme E: stateless go is first-class — no auto-injection of postgres.
      // A go component with a bound postgres (component.databases[0]) emits a
      // postgres-<name> container; without a binding it's compute-only.
      const boundPostgresName = (component.databases ?? [])[0];
      const boundPostgres = boundPostgresName
        ? allDatabases.find((d) => d.type === 'postgres' && d.name === boundPostgresName)
        : undefined;

      if (boundPostgres) {
        // Index by the count of postgres containers already present, so each
        // gets a distinct host-port default (F5).
        const dbIndex = existingPostgresContainerKeys(services).length;
        ensurePostgresServiceFor(services, volumes, boundPostgres, dbIndex);
      }

      if (!serviceKeyExists(services, serviceKey)) {
        // Postgres only: D1 migrations are per-worker and never join the
        // shared barrier (`ensureWorkerD1Migrations`).
        const allMigrateKeys = findServicesByPrefix(services, 'postgres-migrate-');
        if (allMigrateKeys.length > 0) {
          for (const key of allMigrateKeys) {
            ensureMigrateBarrier(services, key);
          }
        }
        const hasMigrateReady = serviceKeyExists(services, 'migrate-ready');
        services.add(
          new yaml.Pair(
            new yaml.Scalar(serviceKey),
            toNode(buildBackendService({ component, hasMigrateReady, boundPostgres })),
          ),
        );
        syncPrimaryDbUrlConfig(doc, serviceKey, boundPostgres);
      }
      break;
    }

    case 'mobile': {
      // First compose-opt-out component type (design §5.17). Metro and device
      // simulators don't containerize, so a mobile app ships NO compose
      // service — it *consumes* the local stack (dev API base URL points at
      // the compose Traefik endpoint). Explicit no-op so the omission is
      // structural, not an accidental fall-through.
      break;
    }
  }

  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
  return { keptRouterRules };
}

/**
 * Re-emit a component's compose service after its `databases` binding
 * changed. Today only the go branch consumes the binding — re-emission
 * swaps in (or removes) the postgres dependency and the PRIMARY_DB_URL secret
 * file.
 */
export async function updateComposeForComponent(
  projectRoot: string,
  component: Component,
  allDatabases: DatabaseResource[],
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);
  ensureNpmrcSecret(doc);

  const serviceKey = serviceKeyFor(component);

  if (component.type === 'go') {
    const boundPostgresName = (component.databases ?? [])[0];
    const boundPostgres = boundPostgresName
      ? allDatabases.find((d) => d.type === 'postgres' && d.name === boundPostgresName)
      : undefined;

    if (boundPostgres) {
      const dbIndex = existingPostgresContainerKeys(services).length;
      ensurePostgresServiceFor(services, volumes, boundPostgres, dbIndex);
    }

    const idx = services.items.findIndex((pair) => getMapKey(pair) === serviceKey);
    const hasMigrateReady = serviceKeyExists(services, 'migrate-ready');
    const fresh = toNode(buildBackendService({ component, hasMigrateReady, boundPostgres }));
    if (idx >= 0) {
      services.items[idx] = new yaml.Pair(new yaml.Scalar(serviceKey), fresh);
    } else {
      services.add(new yaml.Pair(new yaml.Scalar(serviceKey), fresh));
    }
    syncPrimaryDbUrlConfig(doc, serviceKey, boundPostgres);
  } else if (component.type === 'worker') {
    const d1ReadyKey = ensureWorkerD1Migrations(services, volumes, component, allDatabases);
    const idx = services.items.findIndex((pair) => getMapKey(pair) === serviceKey);
    const fresh = toNode(buildWorkerService(component, d1ReadyKey));
    if (idx >= 0) {
      services.items[idx] = new yaml.Pair(new yaml.Scalar(serviceKey), fresh);
    } else {
      services.add(new yaml.Pair(new yaml.Scalar(serviceKey), fresh));
    }
  }

  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
}

/**
 * Update compose.yaml for a newly added DB resource.
 * - D1: nothing — the per-worker migration chain owns D1 (see the branch body)
 * - Postgres: adds `postgres-{name}` container + `schemas-{name}` + `postgres-migrate-{name}` + `pgdata-{name}-dev` volume
 */
export async function updateComposeForDatabase(
  projectRoot: string,
  db: DatabaseResource,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);
  ensureNpmrcSecret(doc);

  if (db.type === 'd1') {
    // Deliberately emits nothing. A D1 database is only ever read by a worker,
    // and each worker's migrations run in its OWN `worker-d1-migrate-*` chain
    // against its OWN `wrangler-state-<worker>` volume — see
    // `ensureWorkerD1Migrations`. A top-level `d1-migrate-<db>` service would
    // migrate a `wrangler-state` volume no container mounts: an extra image
    // build and an extra migration container per `docker compose up`, whose
    // only observable effect is to hold the `migrate-ready` barrier — and
    // therefore every Go service — until it finishes.
    //
    // An unbound D1 correctly gets no compose service at all; binding it to a
    // worker (`updateComposeForComponent`) is what creates its migration chain.
  } else if (db.type === 'postgres') {
    // Per-DB container + per-DB volume + per-DB migrate service.
    const dbIndex = existingPostgresContainerKeys(services).length;
    ensurePostgresServiceFor(services, volumes, db, dbIndex);
    const migrateKey = postgresMigrateServiceKeyFor(db.name);
    setPostgresSchemaServices(doc, services, db);
    const wasFirstMigrate = !serviceKeyExists(services, 'migrate-ready');
    ensureMigrateBarrier(services, migrateKey);
    if (wasFirstMigrate) {
      addMigrateReadyToAppServices(services);
    }
  }

  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
}
