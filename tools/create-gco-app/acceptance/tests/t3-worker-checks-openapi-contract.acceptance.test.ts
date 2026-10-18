/**
 * Runtime proof for the generated strict Worker route and scaffolded validator.
 * All writes happen in copies of the installed shared scaffold. The negative
 * probes copy the prepared project again, so each changes one original defect.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  countTotalTests,
  loadSharedScaffolds,
  requireTier,
  runCommand,
  Tier,
  withMutatedCopy,
  workerDir,
} from '../harness/index.js';

const gate = requireTier(Tier.T3);
const WORKER = 'api';
const CONTRACT_SPEC = `
openapi: 3.0.3
info:
  title: Contract probe
  version: 0.0.1
paths:
  /contract/items/{id}:
    get:
      operationId: getContractItem
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            minLength: 3
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties:
                  id:
                    type: string
components:
  schemas: {}
`.trimStart();

const WORKER_TEST = `
import { toLocaleTag } from '@galanov-and-co/i18n';
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { z } from 'zod';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AppBindings } from '../src/env.js';
import { catalogFor } from '../src/i18n/catalog.js';
import { DEFAULT_LOCALE } from '../src/i18n/locales.js';
import { registerEdgeRoutes } from '../src/generated/orval/edge.strict.gen.js';
import type { EdgeStrictHandlers } from '../src/generated/orval/edge.strict.gen.js';
import { GetContractItemParams } from '../src/generated/orval/edge.zod.js';
import { zValidator } from '../src/middleware/openapi-validator.js';

// The bindings the Worker's requests carry: the validator reads its message through ASSETS.
const BINDINGS = {
  ASSETS: env.ASSETS,
  I18N_MODE: 'production',
  I18N_REFUSE_UNKEPT_DATES: true,
} satisfies AppBindings['Bindings'];

// invalid_request's message in the default language, the one a request with no Accept-Language gets.
let message: string;
beforeAll(async () => {
  const t = await catalogFor(env, toLocaleTag(DEFAULT_LOCALE), { mode: 'production', refuseUnkeptDates: true });
  message = t('error.invalid_request');
});

describe('generated strict route', () => {
  const app = new Hono<AppBindings>();
  let receivedId: string | undefined;
  const handlers = {
    getContractItem: async ({ params }) => {
      receivedId = params.id;
      return { status: 200 as const, body: { id: params.id } };
    },
  } satisfies EdgeStrictHandlers;
  registerEdgeRoutes(app, handlers);

  it('generated route accepts a validated path parameter', async () => {
    const response = await app.request('/contract/items/abc', undefined, BINDINGS);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: 'abc' });
    expect(receivedId).toBe('abc');
  });

  it('generated route rejects an invalid path parameter with the exact envelope', async () => {
    const parsed = GetContractItemParams.safeParse({ id: 'ab' });
    expect(parsed.success).toBe(false);
    if (parsed.success) throw new Error('path constraint was not generated');
    const issue = parsed.error.issues[0]?.message;
    expect(issue).toBeTruthy();

    const response = await app.request('/contract/items/ab', undefined, BINDINGS);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      code: 'invalid_request',
      error: 'Request validation failed',
      message,
      fields: { id: issue },
    });
  });
});

describe('project validator field paths', () => {
  const app = new Hono<AppBindings>();
  app.post(
    '/nested',
    zValidator('json', z.object({ profile: z.object({ name: z.string().min(3, 'Name too short') }) })),
    (c) => c.json(c.req.valid('json')),
  );
  app.post(
    '/root',
    zValidator('json', z.string().refine((value) => value === 'ready', 'Expected ready')),
    (c) => c.json(c.req.valid('json')),
  );

  it('maps nested and root issues to fields', async () => {
    const nested = await app.request('/nested', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: { name: 'Al' } }),
    }, BINDINGS);
    expect(nested.status).toBe(422);
    expect(await nested.json()).toEqual({
      code: 'invalid_request',
      error: 'Request validation failed',
      message,
      fields: { 'profile.name': 'Name too short' },
    });

    const root = await app.request('/root', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify('wrong'),
    }, BINDINGS);
    expect(root.status).toBe(422);
    expect(await root.json()).toEqual({
      code: 'invalid_request',
      error: 'Request validation failed',
      message,
      fields: { _root: 'Expected ready' },
    });
  });

  it('passes valid input to the handler', async () => {
    const response = await app.request('/nested', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile: { name: 'Alice' } }),
    }, BINDINGS);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ profile: { name: 'Alice' } });
  });

  it('honors an optional caller hook and still passes valid input through', async () => {
    const hooked = new Hono<AppBindings>();
    const outcomes: boolean[] = [];
    hooked.post('/hook', zValidator('json', z.object({ name: z.string() }), (result, c) => {
      outcomes.push(result.success);
      if (!result.success) return c.json({ overridden: true }, 409);
      return undefined;
    }), (c) => c.json(c.req.valid('json')));

    const invalid = await hooked.request('/hook', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
    }, BINDINGS);
    expect(invalid.status).toBe(409);
    expect(await invalid.json()).toEqual({ overridden: true });

    const valid = await hooked.request('/hook', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Alice' }),
    }, BINDINGS);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ name: 'Alice' });
    expect(outcomes).toEqual([false, true]);
  });
});
`.trimStart();

function workerRoot(projectDir: string): string {
  return path.join(projectDir, workerDir(WORKER));
}

async function checked(command: string, args: string[], cwd: string): Promise<void> {
  const result = await runCommand(command, args, { cwd, timeout: 8 * 60_000 });
  expect(result.exitCode, `${command} ${args.join(' ')} failed:\n${result.output.slice(-3000)}`).toBe(0);
}

async function runWorkerTest(projectDir: string, testName?: string) {
  const args = [
    'exec', 'vitest', 'run', '--config', 'vitest.integration.config.ts',
    'tests/openapi-contract.integration.test.ts', '--reporter=json',
    ...(testName ? ['--testNamePattern', testName] : []),
  ];
  return runCommand('pnpm', args, { cwd: workerRoot(projectDir), timeout: 5 * 60_000 });
}

describe('T3 — installed Worker OpenAPI contract [T3]', () => {
  it.skipIf(gate.skip)(
    `generated route and validator work; original defects fail independently (${gate.reason})`,
    async () => {
      const shared = await loadSharedScaffolds();
      await withMutatedCopy(
        shared.fullMultiStack.projectDir,
        async (projectDir) => {
          const worker = workerRoot(projectDir);
          await writeFile(path.join(projectDir, 'packages/openapi/edge.yaml'), CONTRACT_SPEC);
          await checked('pnpm', ['--filter', '@packages/openapi', 'run', 'build'], projectDir);
          await checked('pnpm', ['run', 'openapi:codegen'], worker);

          const generatedPath = path.join(worker, 'src/generated/orval/edge.strict.gen.ts');
          const generated = await readFile(generatedPath, 'utf-8');
          expect(generated).toMatch(/app\.get\(['"]\/contract\/items\/:id['"]/);
          expect(generated).toContain("../../middleware/openapi-validator.js");

          await mkdir(path.join(worker, 'tests'), { recursive: true });
          await writeFile(path.join(worker, 'tests/openapi-contract.integration.test.ts'), WORKER_TEST);
          await checked('pnpm', ['run', 'lint:tsc'], worker);

          const positive = await runWorkerTest(projectDir);
          expect(positive.exitCode, positive.output.slice(-3000)).toBe(0);
          expect(countTotalTests(positive)).toBe(5);

          const routeProbe = await withMutatedCopy(projectDir, async (mutated) => {
            const file = path.join(workerRoot(mutated), 'src/generated/orval/edge.strict.gen.ts');
            const source = await readFile(file, 'utf-8');
            expect(source).toContain('/contract/items/:id');
            await writeFile(file, source.replace('/contract/items/:id', '/contract/items/{id}'));
            return runWorkerTest(mutated, 'generated route accepts a validated path parameter');
          }, { label: 'worker-openapi-route-original-defect', excludeNodeModules: false });
          expect(routeProbe.exitCode).not.toBe(0);
          expect(routeProbe.output).toContain('generated route accepts a validated path parameter');
          expect(routeProbe.output).toContain('404');

          const validatorProbe = await withMutatedCopy(projectDir, async (mutated) => {
            const file = path.join(workerRoot(mutated), 'src/middleware/openapi-validator.ts');
            await writeFile(file, "export { zValidator } from '@hono/zod-validator';\n");
            return runWorkerTest(
              mutated,
              'generated route rejects an invalid path parameter with the exact envelope',
            );
          }, { label: 'worker-openapi-validator-original-defect', excludeNodeModules: false });
          expect(validatorProbe.exitCode).not.toBe(0);
          expect(validatorProbe.output).toContain(
            'generated route rejects an invalid path parameter with the exact envelope',
          );
          expect(validatorProbe.output).toContain('400');
        },
        { label: 'worker-openapi-contract-positive', excludeNodeModules: false },
      );
    },
    30 * 60_000,
  );
});
