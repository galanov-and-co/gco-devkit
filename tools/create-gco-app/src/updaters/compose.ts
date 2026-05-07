import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import * as yaml from 'yaml';
import type { Component } from '../engine/template.js';

async function readComposeDoc(filePath: string): Promise<yaml.Document> {
  if (existsSync(filePath)) {
    const content = await readFile(filePath, 'utf-8');
    return yaml.parseDocument(content);
  }
  return yaml.parseDocument('services: {}\n');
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

function serviceKeyExists(services: yaml.YAMLMap, key: string): boolean {
  return services.items.some(
    (pair) => pair instanceof yaml.Pair && getMapKey(pair) === key,
  );
}

/** Convert a plain JS object to a yaml Document's content node */
function toNode(value: unknown): yaml.Node {
  const doc = yaml.parseDocument(yaml.stringify(value));
  return doc.contents as yaml.Node;
}

/** Build a frontend service block for compose.yaml */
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

/** Build a worker service block for compose.cloudflare.yaml */
function buildWorkerService(component: Component, d1ComponentName: string | null): Record<string, unknown> {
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
    volumes: ['wrangler-state:/app/cloudflare/.wrangler'],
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

  if (d1ComponentName !== null) {
    service['depends_on'] = {
      [`d1-migrate-${d1ComponentName}`]: { condition: 'service_completed_successfully' },
    };
  }

  return service;
}

/** Build a backend service block for compose.server.yaml */
function buildBackendService(component: Component): Record<string, unknown> {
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
    depends_on: {
      postgres: { condition: 'service_healthy' },
    },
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

/** Build a d1-migrate service block for compose.cloudflare.yaml */
function buildD1MigrateService(_component: Component): Record<string, unknown> {  // eslint-disable-line @typescript-eslint/no-unused-vars
  return {
    build: {
      context: '.',
      dockerfile: 'cloudflare/d1/Dockerfile',
    },
    volumes: ['wrangler-state:/app/cloudflare/.wrangler'],
  };
}

/** Add postgres service if not already present */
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
 * Update the appropriate compose file for the given component.
 * Also updates compose.yaml's `include:` list if a new compose file is created.
 */
export async function updateCompose(
  projectRoot: string,
  component: Component,
  allComponents: Component[],
): Promise<void> {
  const d1Component = allComponents.find((c) => c.type === 'd1') ?? null;

  switch (component.type) {
    case 'frontend':
      await updateComposeYaml(projectRoot, component);
      break;

    case 'backend':
      await updateComposeServer(projectRoot, component);
      await ensureInclude(projectRoot, 'compose.server.yaml');
      break;

    case 'worker':
      await updateComposeCloudflare(projectRoot, component, d1Component ? d1Component.name : null);
      await ensureInclude(projectRoot, 'compose.cloudflare.yaml');
      break;

    case 'd1':
      await updateComposeCloudflareD1(projectRoot, component);
      await ensureInclude(projectRoot, 'compose.cloudflare.yaml');
      break;
  }
}

async function updateComposeYaml(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);

  if (!serviceKeyExists(services, component.name)) {
    const serviceBlock = buildFrontendService(component);
    services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(serviceBlock)));
  }

  await writeFile(filePath, doc.toString(), 'utf-8');
}

async function updateComposeServer(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.server.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);

  // Ensure postgres exists (first backend adds it)
  ensurePostgresService(services);

  // Add pgdata-dev volume
  if (!serviceKeyExists(volumes, 'pgdata-dev')) {
    volumes.add(new yaml.Pair(new yaml.Scalar('pgdata-dev'), new yaml.Scalar(null)));
  }

  if (!serviceKeyExists(services, component.name)) {
    const serviceBlock = buildBackendService(component);
    services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(serviceBlock)));
  }

  await writeFile(filePath, doc.toString(), 'utf-8');
}

async function updateComposeCloudflare(
  projectRoot: string,
  component: Component,
  d1ComponentName: string | null,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.cloudflare.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);

  // Ensure wrangler-state volume
  if (!serviceKeyExists(volumes, 'wrangler-state')) {
    volumes.add(new yaml.Pair(new yaml.Scalar('wrangler-state'), new yaml.Scalar(null)));
  }

  if (!serviceKeyExists(services, component.name)) {
    const serviceBlock = buildWorkerService(component, d1ComponentName);
    services.add(new yaml.Pair(new yaml.Scalar(component.name), toNode(serviceBlock)));
  }

  await writeFile(filePath, doc.toString(), 'utf-8');
}

async function updateComposeCloudflareD1(
  projectRoot: string,
  component: Component,
): Promise<void> {
  const filePath = path.join(projectRoot, 'compose.cloudflare.yaml');
  const doc = await readComposeDoc(filePath);
  const services = ensureServicesMap(doc);
  const volumes = ensureVolumesMap(doc);

  // Ensure wrangler-state volume
  if (!serviceKeyExists(volumes, 'wrangler-state')) {
    volumes.add(new yaml.Pair(new yaml.Scalar('wrangler-state'), new yaml.Scalar(null)));
  }

  const migrateKey = `d1-migrate-${component.name}`;
  if (!serviceKeyExists(services, migrateKey)) {
    const serviceBlock = buildD1MigrateService(component);
    services.add(new yaml.Pair(new yaml.Scalar(migrateKey), toNode(serviceBlock)));
  }

  await writeFile(filePath, doc.toString(), 'utf-8');
}

/**
 * Ensure a compose file is listed in the `include:` block of compose.yaml.
 */
async function ensureInclude(
  projectRoot: string,
  composeFile: string,
): Promise<void> {
  const mainComposePath = path.join(projectRoot, 'compose.yaml');

  let doc: yaml.Document;
  if (!existsSync(mainComposePath)) {
    // Create a minimal compose.yaml with the include entry
    doc = yaml.parseDocument('include: []\n');
  } else {
    doc = await readComposeDoc(mainComposePath);
  }

  let include = doc.get('include');
  if (!include || !(include instanceof yaml.YAMLSeq)) {
    doc.set('include', new yaml.YAMLSeq());
    include = doc.get('include');
  }

  const includeSeq = include as yaml.YAMLSeq;
  const existing = includeSeq.items.map((item) =>
    item instanceof yaml.Scalar ? String(item.value) : String(item),
  );

  if (!existing.includes(composeFile)) {
    includeSeq.add(new yaml.Scalar(composeFile));
  }

  await writeFile(mainComposePath, doc.toString(), 'utf-8');
}
