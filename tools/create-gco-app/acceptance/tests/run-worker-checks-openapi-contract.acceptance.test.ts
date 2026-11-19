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
  runVitestJson,
  Tier,
  vitestTestFailure,
  withMutatedCopy,
  workerDir,
} from '../harness/index.js';

const gate = requireTier(Tier.Run);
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
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/RequestValidationErrorResponse'
components:
  schemas:
    # portfolio/rules/packages/openapi.md §10, closed so that a field the schema does not declare fails the typecheck.
    RequestValidationErrorResponse:
      type: object
      required: [code, error, fields]
      additionalProperties: false
      properties:
        code:
          type: string
          enum: [VALIDATION_FAILED]
        error:
          type: string
        detail:
          type: string
        fields:
          type: object
          additionalProperties:
            type: string
`.trimStart();

// The bridge `edge.strict.gen.ts` imports for a declared 422. Nothing generates it; a product writes it by hand.
const EDGE_ERRORS = `
import type { components } from './edge.types.js';

export type RequestValidationError = components['schemas']['RequestValidationErrorResponse'];
`.trimStart();

const WORKER_TEST = `
import { env } from 'cloudflare:workers';
import { Hono } from 'hono';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import type { AppBindings } from '../src/env.js';
import type { RequestValidationError } from '../src/generated/orval/edge.errors.js';
import { registerEdgeRoutes } from '../src/generated/orval/edge.strict.gen.js';
import type { EdgeStrictHandlers } from '../src/generated/orval/edge.strict.gen.js';
import { GetContractItemParams } from '../src/generated/orval/edge.zod.js';
import { zValidator } from '../src/middleware/openapi-validator.js';

// The bindings every request to the Worker carries.
const BINDINGS = {
  ASSETS: env.ASSETS,
  I18N_MODE: 'production',
  I18N_REFUSE_UNKEPT_DATES: true,
} satisfies AppBindings['Bindings'];

// The 422 body the spec declares. Typed by the generated schema, which is closed, so a field §10 does not declare
// fails lint:tsc before the test runs.
function validationBody(fields: Record<string, string>): RequestValidationError {
  return { code: 'VALIDATION_FAILED', error: 'Validation error', detail: 'Request validation failed', fields };
}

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
    expect(await response.json()).toStrictEqual(validationBody({ id: String(issue) }));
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
    expect(await nested.json()).toStrictEqual(validationBody({ 'profile.name': 'Name too short' }));

    const root = await app.request('/root', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify('wrong'),
    }, BINDINGS);
    expect(root.status).toBe(422);
    expect(await root.json()).toStrictEqual(validationBody({ _root: 'Expected ready' }));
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
    'run', '--config', 'vitest.integration.config.ts',
    'tests/openapi-contract.integration.test.ts',
    ...(testName ? ['--testNamePattern', testName] : []),
  ];
  return runVitestJson(args, { cwd: workerRoot(projectDir), timeout: 5 * 60_000 });
}

describe('run — installed Worker OpenAPI contract [run]', () => {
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
          await writeFile(path.join(worker, 'src/generated/orval/edge.errors.ts'), EDGE_ERRORS);

          const generatedPath = path.join(worker, 'src/generated/orval/edge.strict.gen.ts');
          const generated = await readFile(generatedPath, 'utf-8');
          expect(generated).toMatch(/app\.get\(['"]\/contract\/items\/:id['"]/);
          expect(generated).toContain("../../middleware/openapi-validator.js");
          expect(generated).toContain('{ status: 422; body: RequestValidationError }');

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
          }, { label: 'worker-openapi-route-original-defect' });
          expect(routeProbe.exitCode).not.toBe(0);
          expect(
            vitestTestFailure(routeProbe, 'generated route accepts a validated path parameter'),
            routeProbe.output.slice(-3000),
          ).toContain('404');

          const validatorProbe = await withMutatedCopy(projectDir, async (mutated) => {
            const file = path.join(workerRoot(mutated), 'src/middleware/openapi-validator.ts');
            await writeFile(file, "export { zValidator } from '@hono/zod-validator';\n");
            return runWorkerTest(
              mutated,
              'generated route rejects an invalid path parameter with the exact envelope',
            );
          }, { label: 'worker-openapi-validator-original-defect' });
          expect(validatorProbe.exitCode).not.toBe(0);
          expect(
            vitestTestFailure(
              validatorProbe,
              'generated route rejects an invalid path parameter with the exact envelope',
            ),
            validatorProbe.output.slice(-3000),
          ).toContain('400');
        },
        { label: 'worker-openapi-contract-positive' },
      );
    },
    30 * 60_000,
  );
});
