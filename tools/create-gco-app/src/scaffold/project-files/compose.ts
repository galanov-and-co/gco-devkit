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

function buildFrontendService(component: Component): Record<string, unknown> {
  return {
    build: {
      context: '.',
      dockerfile: `${component.path}/Dockerfile`,
      target: 'dev',
    },
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${component.name}.rule=Host(\`localhost\`)`,
      `traefik.http.routers.${component.name}.priority=1`,
      `traefik.http.services.${component.name}.loadbalancer.server.port=4321`,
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

function buildWorkerService(component: Component, hasMigrateReady: boolean): Record<string, unknown> {
  const service: Record<string, unknown> = {
    build: {
      context: '.',
      dockerfile: `${component.path}/Dockerfile`,
      target: 'dev',
    },
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${component.name}.rule=PathPrefix(\`/edge\`)`,
      `traefik.http.services.${component.name}.loadbalancer.server.port=8787`,
    ],
    volumes: ['wrangler-state:/app/edge/.wrangler'],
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

function buildBackendService(component: Component, hasMigrateReady: boolean): Record<string, unknown> {
  return {
    build: {
      context: `./${component.path}`,
      dockerfile: 'Dockerfile',
      target: 'dev',
    },
    labels: [
      'traefik.enable=true',
      `traefik.http.routers.${component.name}.rule=PathPrefix(\`/api\`)`,
      `traefik.http.services.${component.name}.loadbalancer.server.port=8080`,
    ],
    volumes: ['./packages/openapi:/packages/openapi:ro'],
    environment: {
      DB_PRIMARY_URL:
        'postgres://app:dev_password@postgres:5432/app_dev?sslmode=disable',
      DB_REPLICA_URL:
        'postgres://app:dev_password@postgres:5432/app_dev?sslmode=disable',
    },
    depends_on: hasMigrateReady
      ? { 'migrate-ready': { condition: 'service_completed_successfully' } }
      : { postgres: { condition: 'service_healthy' } },
    healthcheck: {
      test: ['CMD-SHELL', 'wget -qO- http://localhost:8080/api/health || exit 1'],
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
  // Worker: has wrangler-state volume
  const volumes = serviceNode.get('volumes');
  if (volumes instanceof yaml.YAMLSeq) {
    for (const item of volumes.items) {
      if (item instanceof yaml.Scalar && String(item.value).startsWith('wrangler-state:')) {
        return true;
      }
    }
  }
  // Go backend: has DB_PRIMARY_URL environment variable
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
      serviceKey === 'postgres' ||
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
    build: {
      context: '.',
      dockerfile: `${db.path}/Dockerfile`,
    },
    volumes: ['wrangler-state:/app/edge/.wrangler'],
  };
}

function buildPostgresMigrateService(db: DatabaseResource): Record<string, unknown> {
  return {
    build: {
      context: db.path,
      dockerfile: 'Dockerfile',
    },
    environment: {
      DB_URL: 'postgres://app:dev_password@postgres:5432/app_dev?sslmode=disable',
    },
    depends_on: {
      postgres: { condition: 'service_healthy' },
    },
  };
}

/** Return all service keys that start with a given prefix. */
function findServicesByPrefix(services: yaml.YAMLMap, prefix: string): string[] {
  return services.items
    .map((pair) => getMapKey(pair))
    .filter((key) => key.startsWith(prefix));
}

function ensurePostgresService(services: yaml.YAMLMap): void {
  if (serviceKeyExists(services, 'postgres')) return;
  const postgresService = {
    image: 'postgres:17-alpine',
    ports: ['${HOST_POSTGRES_PORT:-5432}:5432'],
    environment: {
      POSTGRES_DB: 'app_dev',
      POSTGRES_USER: 'app',
      POSTGRES_PASSWORD: 'dev_password',
    },
    volumes: ['pgdata-dev:/var/lib/postgresql/data'],
    healthcheck: {
      test: ['CMD-SHELL', 'pg_isready -U app -d app_dev'],
      interval: '5s',
      timeout: '3s',
      retries: 5,
    },
  };
  services.add(new yaml.Pair(new yaml.Scalar('postgres'), toNode(postgresService)));
}

/**
 * Update compose.yaml for the given component.
 * All services live in a single compose.yaml — no separate edge/server files.
 */
export async function updateCompose(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);

  switch (component.type) {
    case 'frontend': {
      if (!serviceKeyExists(services, component.name)) {
        services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(buildFrontendService(component))));
      }
      break;
    }

    case 'worker': {
      if (!serviceKeyExists(volumes, 'wrangler-state')) {
        volumes.add(new yaml.Pair(new yaml.Scalar('wrangler-state'), new yaml.Scalar(null)));
      }
      if (!serviceKeyExists(services, component.name)) {
        // Ensure migrate-ready exists if there are already any migrate services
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
        services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(buildWorkerService(component, hasMigrateReady))));
      }
      break;
    }

    case 'go': {
      ensurePostgresService(services);
      if (!serviceKeyExists(volumes, 'pgdata-dev')) {
        volumes.add(new yaml.Pair(new yaml.Scalar('pgdata-dev'), new yaml.Scalar(null)));
      }
      if (!serviceKeyExists(services, component.name)) {
        // Ensure migrate-ready exists if there are already any migrate services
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
        services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(buildBackendService(component, hasMigrateReady))));
      }
      break;
    }
  }

  await writeFile(filePath, doc.toString(), 'utf-8');
}

/**
 * Update compose.yaml for a newly added DB resource.
 * - D1: adds `d1-migrate-{name}` service + `wrangler-state` volume
 * - Postgres: adds `postgres-migrate-{name}` service + `postgres` service + `pgdata-dev` volume
 */
export async function updateComposeForDatabase(
  projectRoot: string,
  db: DatabaseResource,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);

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
    ensurePostgresService(services);
    if (!serviceKeyExists(volumes, 'pgdata-dev')) {
      volumes.add(new yaml.Pair(new yaml.Scalar('pgdata-dev'), new yaml.Scalar(null)));
    }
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

  await writeFile(filePath, doc.toString(), 'utf-8');
}
