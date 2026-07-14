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
 * the in-image `pnpm install --frozen-lockfile` is anonymous and 401s. `$HOME/.npmrc` is
 * the right source in both places it is built: a developer's machine (already
 * authenticated, or they could not have installed the repo) and a CI runner (where
 * setup-node-pnpm writes exactly this file from the PACKAGES_READ_TOKEN org secret).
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

function buildFrontendService(component: Component): Record<string, unknown> {
  const routerKey = serviceKeyFor(component);
  return {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${component.path}/Dockerfile`,
      target: 'dev',
    }),
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${routerKey}.rule=Host(\`localhost\`) && PathPrefix(\`/${component.name}\`)`,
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
      ],
    },
  };
}

function buildWorkerService(
  component: Component,
  hasMigrateReady: boolean,
  bindsD1: boolean,
): Record<string, unknown> {
  const routerKey = serviceKeyFor(component);
  // D1-bound workers persist to the SHARED `/app/edge/.wrangler` path so they
  // read the local D1 state the d1-migrate service writes there (F1). A worker
  // with no D1 keeps a per-worker subpath so its KV/R2/secrets don't clobber
  // siblings. wrangler `--persist-to` is one dir for ALL of a process's local
  // state, so D1 sharing forces the whole dir to be shared.
  const persistMount = bindsD1
    ? 'wrangler-state:/app/edge/.wrangler'
    : `wrangler-state:/app/edge/.wrangler/${component.name}`;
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
      ],
    },
  };

  if (hasMigrateReady) {
    service['depends_on'] = { 'migrate-ready': { condition: 'service_completed_successfully' } };
  }

  return service;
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
      // The go app serves under `/api/<name>` internally
      // (StripPrefix("/api/<name>") in cmd/main.go), matching the Traefik
      // router rule. This probe hits the container directly, so it must use
      // the full external path the app serves.
      test: ['CMD-SHELL', `wget -qO- http://localhost:8080/api/${component.name}/health || exit 1`],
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
    service['environment'] = {
      DB_PRIMARY_URL: postgresDevUrl(boundPostgres.name),
      DB_REPLICA_URL: postgresDevUrl(boundPostgres.name),
    };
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

/** Return true if a service node is an application service that needs to wait for migrations. */
function isAppServiceNeedingMigrations(serviceNode: yaml.YAMLMap): boolean {
  // Worker: any mount whose source is the shared wrangler-state volume.
  const volumes = serviceNode.get('volumes');
  if (volumes instanceof yaml.YAMLSeq) {
    for (const item of volumes.items) {
      if (item instanceof yaml.Scalar && String(item.value).startsWith('wrangler-state:')) {
        return true;
      }
    }
  }
  // Go backend with a bound postgres: has DB_PRIMARY_URL environment variable.
  const env = serviceNode.get('environment');
  if (env instanceof yaml.YAMLMap) {
    if (serviceKeyExists(env, 'DB_PRIMARY_URL')) return true;
  }
  return false;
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
      serviceKey.startsWith('d1-migrate-') ||
      serviceKey.startsWith('postgres-migrate-') ||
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

function buildD1MigrateService(db: DatabaseResource): Record<string, unknown> {
  return {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${db.path}/Dockerfile`,
    }),
    // Shared D1 persist dir (F1): the d1-migrate container writes local D1
    // state here and every worker bound to a D1 mounts the same path, so
    // migrations applied here are visible to those workers at runtime.
    volumes: ['wrangler-state:/app/edge/.wrangler'],
  };
}

function buildPostgresMigrateService(db: DatabaseResource): Record<string, unknown> {
  return {
    build: buildWithNpmrcSecret({
      context: '.',
      dockerfile: `${db.path}/Dockerfile`,
    }),
    environment: {
      DB_URL: postgresDevUrl(db.name),
    },
    depends_on: {
      [postgresServiceKeyFor(db.name)]: { condition: 'service_healthy' },
    },
  };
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
 * against this list to drive go-side `DB_PRIMARY_URL` env injection.
 */
export async function updateCompose(
  projectRoot: string,
  component: Component,
  allDatabases: DatabaseResource[] = [],
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);
  ensureNpmrcSecret(doc);

  const serviceKey = serviceKeyFor(component);

  switch (component.type) {
    case 'frontend': {
      if (!serviceKeyExists(services, serviceKey)) {
        services.add(new yaml.Pair(new yaml.Scalar(serviceKey), toNode(buildFrontendService(component))));
      }
      break;
    }

    case 'worker': {
      if (!serviceKeyExists(volumes, 'wrangler-state')) {
        volumes.add(new yaml.Pair(new yaml.Scalar('wrangler-state'), new yaml.Scalar(null)));
      }
      if (!serviceKeyExists(services, serviceKey)) {
        const allMigrateKeys = [
          ...findServicesByPrefix(services, 'd1-migrate-'),
          ...findServicesByPrefix(services, 'postgres-migrate-'),
        ];
        if (allMigrateKeys.length > 0) {
          for (const key of allMigrateKeys) {
            ensureMigrateBarrier(services, key);
          }
        }
        const hasMigrateReady = serviceKeyExists(services, 'migrate-ready');
        // A worker that binds ≥1 D1 shares the wrangler-state persist path
        // with the d1-migrate service(s) so it reads migrated D1 state (F1).
        const bindsD1 = (component.databases ?? []).some((dbName) =>
          allDatabases.some((d) => d.type === 'd1' && d.name === dbName),
        );
        services.add(
          new yaml.Pair(
            new yaml.Scalar(serviceKey),
            toNode(buildWorkerService(component, hasMigrateReady, bindsD1)),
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
        const allMigrateKeys = [
          ...findServicesByPrefix(services, 'd1-migrate-'),
          ...findServicesByPrefix(services, 'postgres-migrate-'),
        ];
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
}

/**
 * Re-emit a component's compose service after its `databases` binding
 * changed. Today only the go branch consumes the binding — re-emission
 * swaps in (or removes) the postgres dependency and DB_*_URL envs.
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
  }

  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
}

/**
 * Update compose.yaml for a newly added DB resource.
 * - D1: adds `d1-migrate-{name}` service + `wrangler-state` volume
 * - Postgres: adds `postgres-{name}` container + `postgres-migrate-{name}` + `pgdata-{name}-dev` volume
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
    if (!serviceKeyExists(volumes, 'wrangler-state')) {
      volumes.add(new yaml.Pair(new yaml.Scalar('wrangler-state'), new yaml.Scalar(null)));
    }
    const migrateKey = `d1-migrate-${db.name}`;
    if (!serviceKeyExists(services, migrateKey)) {
      services.add(new yaml.Pair(new yaml.Scalar(migrateKey), toNode(buildD1MigrateService(db))));
    }
    const wasFirstMigrate = !serviceKeyExists(services, 'migrate-ready');
    ensureMigrateBarrier(services, migrateKey);
    if (wasFirstMigrate) {
      addMigrateReadyToAppServices(services);
    }
  } else if (db.type === 'postgres') {
    // Per-DB container + per-DB volume + per-DB migrate service.
    const dbIndex = existingPostgresContainerKeys(services).length;
    ensurePostgresServiceFor(services, volumes, db, dbIndex);
    const migrateKey = `postgres-migrate-${db.name}`;
    if (!serviceKeyExists(services, migrateKey)) {
      services.add(new yaml.Pair(new yaml.Scalar(migrateKey), toNode(buildPostgresMigrateService(db))));
    }
    const wasFirstMigrate = !serviceKeyExists(services, 'migrate-ready');
    ensureMigrateBarrier(services, migrateKey);
    if (wasFirstMigrate) {
      addMigrateReadyToAppServices(services);
    }
  }

  await writeFile(filePath, serializeComposeDoc(doc), 'utf-8');
}
