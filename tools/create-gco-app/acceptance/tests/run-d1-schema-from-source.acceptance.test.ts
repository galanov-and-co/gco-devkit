/**
 * run — a worker reads its D1 database through the schema its D1 package exports, in the dev stack
 * (portfolio/rules/edge/d1.md §2).
 *
 * One worker `api` bound to the D1 database `main`. The worker gets a route that selects every `example` row through
 * Drizzle, importing the table from `@d1/main/schema/public`; the database's first migration inserts one row. The
 * host never builds the D1 package, so no `edge/d1/main/dist` exists anywhere: the stack works only when the export
 * names a file the image holds and the image installs what that file imports.
 *
 *  - `stack:up` builds the worker image and the D1 migrate image; the migrate step applies the migration, seed
 *    included; the route answers the seeded row through Traefik; `stack:down`.
 *  - The worker's `lint:tsc` type-checks the schema source it imports: it passes, and a type error in
 *    `public/schema.ts` fails it, naming that file.
 *  - In the worker image, `@d1/main/schema/public` resolves to a file that exists (an export naming a `dist/` the host
 *    never built does not), and `drizzle-orm` is installed for the D1 package (an install filtered to the worker
 *    alone leaves it out, and `wrangler dev` cannot bundle the schema).
 *
 * Negative: the same row fails on templates whose export names `dist/` ("Could not resolve
 * \"@d1/main/schema/public\"") and on a worker image installed without the D1 package ("Could not resolve
 * \"drizzle-orm/sqlite-core\""): the worker never becomes healthy and the row reports its log.
 */

import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS,
  acceptanceLiveStackTimeoutMs,
  cleanupDir,
  composeBuildEnv,
  copyScaffold,
  generateViaCreate,
  IMAGE_FILE_HOOK_TIMEOUT_MS,
  liveStackProjectName,
  prepareLiveStack,
  requireCapabilities,
  requireTier,
  reserveImageFile,
  runCommand,
  startLiveStack,
  stopLiveStack,
  Tier,
  type CommandResult,
  type GeneratedScaffold,
  type StartedLiveStack,
  WITHOUT_NODE_MODULES,
} from '../harness/index.js';
import type { Scenario } from '../scenarios.js';

const gate = requireTier(Tier.Run);
const dockerGate = requireCapabilities('docker');
const skip = gate.skip || dockerGate.skip;
const skipReason = (gate.skip ? gate.reason : dockerGate.reason) ?? '';

const SCENARIO: Scenario = {
  slug: 'd1-schema-from-source',
  description: 'One worker bound to one D1 database, reading it through the schema the D1 package exports.',
  components: [{ type: 'worker', name: 'api' }],
  databases: [{ type: 'd1', name: 'main' }],
  isMultiInstance: false,
};

const WORKER_DIR = path.join('edge', 'workers', 'api');
const D1_DIR = path.join('edge', 'd1', 'main');
const SEED = { id: 42, name: 'seeded-in-stack' } as const;
/** The worker's route, behind Traefik's `/edge/api` prefix. */
const ROUTE = '/edge/api/public/examples';

/** The worker module: every `example` row, read through Drizzle from the table the D1 package exports. */
const ROUTES_TS = `import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';

import { example } from '@d1/main/schema/public';

import type { AppBindings } from '../env.js';

/** Every \`example\` row, read through Drizzle from the schema the D1 package exports. */
export const publicRoutes = new Hono<AppBindings>().get('/examples', async (c) => {
  const rows = await drizzle(c.var.d1_main).select().from(example).all();
  return c.json(rows.map((row) => ({ id: row.id, name: row.name.toUpperCase() })));
});
`;

/** Mount `publicRoutes` beside the template's `greetingRoutes`; throws when the anchors moved. */
async function mountPublicRoutes(workerDir: string): Promise<void> {
  await mkdir(path.join(workerDir, 'src', 'public'), { recursive: true });
  await writeFile(path.join(workerDir, 'src', 'public', 'routes.ts'), ROUTES_TS, 'utf-8');
  await writeFile(path.join(workerDir, 'src', 'public', 'index.ts'), "export { publicRoutes } from './routes.js';\n", 'utf-8');
  const indexTs = path.join(workerDir, 'src', 'index.ts');
  const before = await readFile(indexTs, 'utf-8');
  const importAnchor = "import { greetingRoutes } from './greeting/index.js';";
  const routeAnchor = "  app.route('/greeting', greetingRoutes);";
  if (!before.includes(importAnchor) || !before.includes(routeAnchor)) {
    throw new Error(`${indexTs}: the greeting route's import or mount moved; the public route cannot be added`);
  }
  await writeFile(
    indexTs,
    before
      .replace(importAnchor, `${importAnchor}\nimport { publicRoutes } from './public/index.js';`)
      .replace(routeAnchor, `${routeAnchor}\n  app.route('/public', publicRoutes);`),
    'utf-8',
  );
}

/** Every `dist` directory under `edge/d1/*`, relative to `root`. */
async function d1Dists(root: string): Promise<string[]> {
  const d1 = path.join(root, 'edge', 'd1');
  return (await readdir(d1)).map((db) => path.join('edge', 'd1', db, 'dist')).filter((dist) => existsSync(path.join(root, dist)));
}

describe('run — a worker reads its D1 database through the schema the D1 package exports [run]', () => {
  let scaffold: GeneratedScaffold | undefined;
  /** A copy of the scaffold without its host install, for the images: `prepareLiveStack` re-locks it. */
  let liveDir: string | undefined;
  let project: string | undefined;
  let started: StartedLiveStack | undefined;
  const liveStackTimeoutMs = acceptanceLiveStackTimeoutMs();

  const projectDir = (): string => scaffold!.projectDir;

  const compose = async (args: string[], timeout = 2 * 60_000): Promise<CommandResult> =>
    runCommand('docker', ['compose', '-p', project!, '-f', 'compose.yaml', '-f', 'compose.acceptance.yaml', ...args], {
      cwd: liveDir!,
      timeout,
      env: { COMPOSE_BAKE: 'false', ...(await composeBuildEnv()), ...(started?.hostPorts ?? {}) },
    });

  /** One shell command in the running worker container. */
  const inWorker = async (script: string): Promise<CommandResult> => compose(['exec', '-T', 'worker-api', 'sh', '-c', script]);

  beforeAll(async () => {
    if (skip) return;
    scaffold = await generateViaCreate(SCENARIO, { generateLockfile: true });
    const install = await runCommand('pnpm', ['install', '--frozen-lockfile'], { cwd: projectDir(), timeout: 15 * 60_000 });
    if (install.exitCode !== 0) throw new Error(`pnpm install:\n${install.output.slice(-4000)}`);
    await mountPublicRoutes(path.join(projectDir(), WORKER_DIR));
    const generate = await runCommand('pnpm', ['run', 'db:generate'], { cwd: path.join(projectDir(), D1_DIR), timeout: 5 * 60_000 });
    if (generate.exitCode !== 0) throw new Error(`db:generate:\n${generate.output.slice(-3000)}`);
    const migrations = path.join(projectDir(), D1_DIR, 'public', 'migrations');
    const sql = (await readdir(migrations)).filter((file) => file.endsWith('.sql'));
    if (sql.length !== 1) throw new Error(`${migrations}: expected the one generated migration, found ${JSON.stringify(sql)}`);
    // The seed rides in the migration, so the stack's own migrate step is what writes it.
    await appendFile(
      path.join(migrations, sql[0]!),
      `\n--> statement-breakpoint\nINSERT INTO example (id, name) VALUES (${SEED.id}, '${SEED.name}');\n`,
      'utf-8',
    );
  }, 30 * 60_000);

  // This file's turn on the Docker engine: one image file builds at a time. Its own hook and timeout,
  // so a wait for another run never counts against a build or a test.
  beforeAll(async () => {
    if (!skip) await reserveImageFile();
  }, IMAGE_FILE_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    if (project && liveDir) await stopLiveStack(liveDir, project);
    if (liveDir) await cleanupDir(path.dirname(liveDir));
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it.skipIf(skip)(`the host holds no edge/d1/*/dist after install and db:generate (${skipReason})`, async () => {
    expect(await d1Dists(projectDir())).toEqual([]);
  });

  it.skipIf(skip)(
    `the worker's lint:tsc reads the schema source: passes, and fails on a type error in schema.ts [positive + negative] (${skipReason})`,
    async () => {
      const lintTsc = (): Promise<CommandResult> =>
        runCommand('pnpm', ['run', 'lint:tsc'], { cwd: path.join(projectDir(), WORKER_DIR), timeout: 6 * 60_000 });
      const clean = await lintTsc();
      expect(clean.exitCode, `worker lint:tsc:\n${clean.output.slice(-3000)}`).toBe(0);

      const schema = path.join(projectDir(), D1_DIR, 'public', 'schema.ts');
      const source = await readFile(schema, 'utf-8');
      try {
        await appendFile(schema, "\nexport const notANumber: number = 'a string';\n", 'utf-8');
        const broken = await lintTsc();
        expect(broken.exitCode, `worker lint:tsc must fail on the schema's type error:\n${broken.output}`).not.toBe(0);
        expect(broken.output).toMatch(/d1\/main\/public\/schema\.ts\(\d+,\d+\): error TS2322/);
      } finally {
        await writeFile(schema, source, 'utf-8');
      }
    },
    15 * 60_000,
  );

  it.skipIf(skip)(
    `stack:up serves the seeded row through the worker's @d1/main/schema/public import, then stack:down [positive + negative] (${skipReason})`,
    async () => {
      liveDir = await copyScaffold(projectDir(), { label: 'd1-schema-from-source-live', reads: WITHOUT_NODE_MODULES });
      project = liveStackProjectName(liveDir);
      expect(await d1Dists(liveDir), 'the image build context').toEqual([]);
      await prepareLiveStack(liveDir);
      try {
        started = await startLiveStack(liveDir, { timeoutMs: liveStackTimeoutMs });
      } catch (error) {
        // The red this row exists for is the worker's own log line: say it, not only that the stack timed out.
        const logs = await runCommand(
          'docker',
          ['compose', '-p', project, 'logs', '--no-color', '--tail', '80', 'worker-api'],
          { cwd: liveDir, timeout: 60_000 },
        );
        throw new Error(`stack:up failed: ${(error as Error).message}\nworker-api log:\n${logs.output.slice(-6000)}`);
      }

      // Cause 1: the export names a file the image holds; the host built no dist/, and neither did the image.
      const resolved = await inWorker(
        `cd /app/${WORKER_DIR} && node --input-type=module -e ` +
          `"const u = import.meta.resolve('@d1/main/schema/public'); ` +
          `const f = (await import('node:url')).fileURLToPath(u); ` +
          `console.log(f, (await import('node:fs')).existsSync(f))"; ` +
          `ls -d /app/${D1_DIR}/dist 2>/dev/null || echo 'no dist'`,
      );
      expect(resolved.exitCode, `resolve in the worker image:\n${resolved.output}`).toBe(0);
      expect(resolved.stdout).toBe(`/app/${D1_DIR}/public/schema.ts true\nno dist\n`);

      // Cause 2: the image installed the D1 package's own dependencies, which the schema imports.
      const installed = await inWorker(`node -p "require('/app/${D1_DIR}/node_modules/drizzle-orm/package.json').name"`);
      expect(installed.exitCode, `drizzle-orm for the D1 package in the worker image:\n${installed.output}`).toBe(0);
      expect(installed.stdout).toBe('drizzle-orm\n');

      const response = await fetch(`${started.origin}${ROUTE}`);
      const body = await response.text();
      expect(response.status, `GET ${ROUTE}: ${body}`).toBe(200);
      expect(JSON.parse(body)).toEqual([{ id: SEED.id, name: SEED.name.toUpperCase() }]);

      await stopLiveStack(liveDir, project);
      const left = await runCommand('docker', ['compose', '-p', project, 'ps', '-a', '-q'], { cwd: liveDir, timeout: 60_000 });
      expect(left.stdout.trim(), 'containers left after stack:down').toBe('');
      project = undefined;
    },
    liveStackTimeoutMs + ACCEPTANCE_LIVE_STACK_HOOK_GRACE_MS,
  );
});
