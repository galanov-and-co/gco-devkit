import { describe, expect, it } from 'vitest';

import { generateStrictContract, parseOperations } from '../workers-strict-gen-lib.js';
import type {
  GeneratorOptions,
  ManualOperationEntry,
  OperationEntry,
} from '../workers-strict-gen-lib.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const OPTIONS: GeneratorOptions = {
  zodImportPath: './edge.zod.js',
  envImportPath: '../../env.js',
};

const SINGLE_OP_SPEC = `
openapi: '3.0.3'
info:
  title: Test API
  version: 0.0.1
paths:
  /health:
    get:
      operationId: getWorkersHealth
      parameters:
        - name: verbose
          in: query
          required: false
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
`.trim();

const TWO_OP_SPEC = `
openapi: '3.0.3'
info:
  title: Test API
  version: 0.0.1
paths:
  /health:
    get:
      operationId: getWorkersHealth
      parameters:
        - name: verbose
          in: query
          required: false
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
  /health/ready:
    get:
      operationId: getWorkersReadiness
      parameters:
        - name: verbose
          in: query
          required: false
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
`.trim();

// ---------------------------------------------------------------------------
// Happy-path tests
// ---------------------------------------------------------------------------

describe('parseOperations + generateStrictContract — happy path', () => {
  it('single-operation: emits handler type and route registration', () => {
    const { strict: ops } = parseOperations(SINGLE_OP_SPEC);
    expect(ops).toHaveLength(1);

    const output = generateStrictContract(ops, OPTIONS);

    // Result type alias
    expect(output).toContain('export type GetWorkersHealthResult =');
    expect(output).toContain('| { status: 200; body: z.infer<typeof GetWorkersHealthResponse> }');
    expect(output).toContain('| { status: 422; body: RequestValidationError }');

    // Handler type
    expect(output).toContain('export type EdgeStrictHandlers = {');
    expect(output).toContain('getWorkersHealth: (req: {');
    expect(output).toContain('query: z.infer<typeof GetWorkersHealthQueryParams>;');
    expect(output).toContain('}) => Promise<GetWorkersHealthResult>;');

    // Route registration
    expect(output).toContain('export function registerEdgeRoutes(');
    expect(output).toContain("app.get('/health'");
    expect(output).toContain("zValidator('query', GetWorkersHealthQueryParams)");
    expect(output).toContain('h.getWorkersHealth({');
    expect(output).toContain("query: c.req.valid('query'),");
    expect(output).toContain('return c.json(result.body, result.status as ContentfulStatusCode);');

    // Imports
    expect(output).toContain("import type { z } from 'zod'");
    expect(output).toContain("import type { Hono } from 'hono'");
    expect(output).toContain("import type { ContentfulStatusCode } from 'hono/utils/http-status'");
    expect(output).toContain(`import type { AppBindings } from '../../env.js'`);
    expect(output).toContain(`from './edge.zod.js'`);
    expect(output).toContain(`from '../../middleware/openapi-validator.js'`);
    expect(output).toContain('GetWorkersHealthQueryParams');
    expect(output).toContain('GetWorkersHealthResponse');
    expect(output).toContain(`import type { RequestValidationError } from './edge.errors.js'`);
  });

  it('multiple-operations: both appear in output', () => {
    const { strict: ops } = parseOperations(TWO_OP_SPEC);
    expect(ops).toHaveLength(2);

    const output = generateStrictContract(ops, OPTIONS);

    // Both result types
    expect(output).toContain('export type GetWorkersHealthResult =');
    expect(output).toContain('export type GetWorkersReadinessResult =');

    // Both handler types
    expect(output).toContain('getWorkersHealth:');
    expect(output).toContain('getWorkersReadiness:');

    // Both routes
    expect(output).toContain("app.get('/health'");
    expect(output).toContain("app.get('/health/ready'");
    expect(output).toContain('GetWorkersReadinessQueryParams');
    expect(output).toContain('GetWorkersReadinessResponse');
  });

  it('no-query-param operation: handler takes no args, route has no zValidator', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /ping:
    get:
      operationId: getPing
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.hasQueryParams).toBe(false);

    const output = generateStrictContract(ops, OPTIONS);

    // Handler takes no args
    expect(output).toContain('getPing: () =>');
    // No zValidator in route
    expect(output).not.toContain("zValidator('query'");
    // Route calls h.getPing() with no args
    expect(output).toContain('h.getPing()');
    // Result uses { status, body }
    expect(output).toContain('return c.json(result.body, result.status as ContentfulStatusCode);');
    // No error types imported (no 422 or default)
    expect(output).not.toContain('edge.errors.js');
  });

  it("operation with path params: derives Params symbol and emits zValidator('param')", () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.hasPathParams).toBe(true);
    expect(ops[0]?.pathParamsSymbol).toBe('GetItemParams');

    const output = generateStrictContract(ops, OPTIONS);

    // Result type alias
    expect(output).toContain('export type GetItemResult =');
    // Handler includes params
    expect(output).toContain('params: z.infer<typeof GetItemParams>;');
    // Route has param validator
    expect(output).toContain("app.get('/items/:id', zValidator('param', GetItemParams)");
    expect(output).not.toContain("app.get('/items/{id}'");
    expect(output).toContain("zValidator('param', GetItemParams)");
    expect(output).toContain("params: c.req.valid('param'),");
    // Zod import includes params symbol
    expect(output).toContain('GetItemParams');
    // No error types imported (no 422 or default in this op)
    expect(output).not.toContain('edge.errors.js');
  });

  it('converts every placeholder in a strict route without changing the parsed OpenAPI path', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /teams/{teamId}/items/{itemId}:
    get:
      operationId: getTeamItem
      parameters:
        - name: teamId
          in: path
          required: true
          schema:
            type: string
        - name: itemId
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops[0]?.path).toBe('/teams/{teamId}/items/{itemId}');

    const output = generateStrictContract(ops, OPTIONS);
    expect(output).toContain(
      "app.get('/teams/:teamId/items/:itemId', zValidator('param', GetTeamItemParams)",
    );
    expect(output).toContain("params: c.req.valid('param'),");
    expect(output).not.toContain("app.get('/teams/{teamId}/items/{itemId}'");
  });

  it("operation with request body: derives Body symbol and emits zValidator('json')", () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /items:
    post:
      operationId: createItem
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.hasBody).toBe(true);
    expect(ops[0]?.bodySymbol).toBe('CreateItemBody');

    const output = generateStrictContract(ops, OPTIONS);

    // Handler includes body
    expect(output).toContain('body: z.infer<typeof CreateItemBody>;');
    // Route has json validator
    expect(output).toContain("zValidator('json', CreateItemBody)");
    expect(output).toContain("body: c.req.valid('json'),");
    // Zod import includes body symbol
    expect(output).toContain('CreateItemBody');
    // No error types imported (no 422 or default in this op)
    expect(output).not.toContain('edge.errors.js');
  });

  it('operation with default response: discriminated union includes { status: number; body: ErrorResponse } arm', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /ping:
    get:
      operationId: getPing
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        default:
          description: Error
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.responseCodes).toContain('default');

    const output = generateStrictContract(ops, OPTIONS);

    // Discriminated union has default arm
    expect(output).toContain('| { status: number; body: ErrorResponse }');
    // Error types imported
    expect(output).toContain(`import type { ErrorResponse } from './edge.errors.js'`);
    // No RequestValidationErrorResponse (no 422)
    expect(output).not.toContain('RequestValidationErrorResponse');
  });

  it('operation with 422 + 200: discriminated union includes RequestValidationError arm', () => {
    const { strict: ops } = parseOperations(SINGLE_OP_SPEC);
    const output = generateStrictContract(ops, OPTIONS);

    expect(output).toContain('| { status: 200; body: z.infer<typeof GetWorkersHealthResponse> }');
    expect(output).toContain('| { status: 422; body: RequestValidationError }');
    expect(output).not.toContain('ErrorResponse');
  });

  it('operation with 422 + default + 200: all three arms in union', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /items:
    get:
      operationId: getItems
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
        default:
          description: Error
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.responseCodes).toContain(422);
    expect(ops[0]?.responseCodes).toContain('default');

    const output = generateStrictContract(ops, OPTIONS);

    expect(output).toContain('| { status: 200; body: z.infer<typeof GetItemsResponse> }');
    expect(output).toContain('| { status: 422; body: RequestValidationError }');
    expect(output).toContain('| { status: number; body: ErrorResponse }');
    expect(output).toContain(
      `import type { RequestValidationError, ErrorResponse } from './edge.errors.js'`,
    );
  });

  it('operation with non-2xx/422 numeric code: emits a status arm with its own declared schema', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /bad:
    get:
      operationId: getBad
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '500':
          description: Server error
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.responseCodes).toContain(500);

    const output = generateStrictContract(ops, OPTIONS);

    // Named numeric non-2xx codes use their own declared schema (not ErrorResponse, not the success schema)
    expect(output).toContain(
      `| { status: 500; body: operations['getBad']['responses'][500]['content']['application/json'] }`,
    );
    // ErrorResponse is NOT used (no default response)
    expect(output).not.toContain('ErrorResponse');
    expect(output).not.toContain('edge.errors.js');
  });

  it('operation with a named error and default: the default arm excludes every declared code', () => {
    const json = `
          content:
            application/json:
              schema:
                type: object`;
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /connect:
    post:
      operationId: connect
      responses:
        '200':
          description: OK${json}
        '403':
          description: Refused${json}
        '422':
          description: Invalid${json}
        default:
          description: Error${json}
`.trim();
    const { strict: ops } = parseOperations(spec);

    const output = generateStrictContract(ops, OPTIONS);

    expect(output).toContain(
      '| { status: Exclude<ContentfulStatusCode, 200 | 403 | 422>; body: ErrorResponse }',
    );
    expect(output).not.toContain('status: number');
  });

  it('operation with 503 numeric code (health pattern): emits a 503 arm with its own declared schema', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /health:
    get:
      operationId: getHealth
      responses:
        '200':
          description: Healthy or degraded
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
        '503':
          description: Unhealthy
          content:
            application/json:
              schema:
                type: object
`.trim();
    const { strict: ops } = parseOperations(spec);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.responseCodes).toContain(503);

    const output = generateStrictContract(ops, OPTIONS);

    expect(output).toContain('| { status: 200; body: z.infer<typeof GetHealthResponse> }');
    expect(output).toContain('| { status: 422; body: RequestValidationError }');
    expect(output).toContain(
      `| { status: 503; body: operations['getHealth']['responses'][503]['content']['application/json'] }`,
    );
    // ErrorResponse is NOT used (no default response)
    expect(output).not.toContain('ErrorResponse');
  });
});

// ---------------------------------------------------------------------------
// Failure mode tests
// ---------------------------------------------------------------------------

describe('parseOperations — failure modes', () => {
  it('(a) throws when operationId is missing', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /no-id:
    get:
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
`.trim();
    expect(() => parseOperations(spec)).toThrow(/\/no-id/);
    expect(() => parseOperations(spec)).toThrow(/missing operationId/);
  });

  it('(b) throws when more than one 2xx response code', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /multi:
    get:
      operationId: getMulti
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '201':
          description: Created
          content:
            application/json:
              schema:
                type: object
`.trim();
    expect(() => parseOperations(spec)).toThrow(/getMulti/);
    expect(() => parseOperations(spec)).toThrow(/more than one 2xx/);
  });

  it('(c) throws when zero 2xx response codes', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /empty:
    get:
      operationId: getEmpty
      responses:
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
`.trim();
    expect(() => parseOperations(spec)).toThrow(/getEmpty/);
    expect(() => parseOperations(spec)).toThrow(/no 2xx response/);
  });

  it('(e) throws when 2xx response has non-JSON content type', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /text:
    get:
      operationId: getText
      responses:
        '200':
          description: OK
          content:
            text/plain:
              schema:
                type: string
`.trim();
    expect(() => parseOperations(spec)).toThrow(/getText/);
    expect(() => parseOperations(spec)).toThrow(/application\/json/);
  });

  it('(e) throws when 2xx response has no content at all', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /empty-content:
    get:
      operationId: getEmptyContent
      responses:
        '200':
          description: OK
`.trim();
    expect(() => parseOperations(spec)).toThrow(/getEmptyContent/);
    expect(() => parseOperations(spec)).toThrow(/application\/json/);
  });
});

// ---------------------------------------------------------------------------
// Determinism test
// ---------------------------------------------------------------------------

describe('generateStrictContract — determinism', () => {
  it('produces byte-identical output on two calls with the same input', () => {
    const { strict: ops } = parseOperations(TWO_OP_SPEC);
    const first = generateStrictContract(ops, OPTIONS);
    const second = generateStrictContract(ops, OPTIONS);
    expect(first).toBe(second);
  });

  it('OperationEntry array can be passed as a typed value', () => {
    const ops: OperationEntry[] = [
      {
        operationId: 'getFoo',
        path: '/foo',
        method: 'get',
        hasQueryParams: false,
        queryParamsSymbol: 'GetFooQueryParams',
        hasPathParams: false,
        pathParamsSymbol: 'GetFooParams',
        hasBody: false,
        bodySymbol: 'GetFooBody',
        responseCodes: [200],
        responseSymbol: 'GetFooResponse',
        successStatus: 200,
      },
    ];
    const out1 = generateStrictContract(ops, OPTIONS);
    const out2 = generateStrictContract(ops, OPTIONS);
    expect(out1).toBe(out2);
    expect(out1).toContain('getFoo');
  });
});

// ---------------------------------------------------------------------------
// Manual mode tests
// ---------------------------------------------------------------------------

const MANUAL_OP_SPEC = `
openapi: '3.0.3'
info:
  title: Test API
  version: 0.0.1
paths:
  /data/stream:
    get:
      operationId: streamData
      x-workers-handler-mode: manual
      responses:
        '200':
          description: SSE stream
          content:
            text/event-stream:
              schema:
                type: string
`.trim();

const MIXED_SPEC = `
openapi: '3.0.3'
info:
  title: Test API
  version: 0.0.1
paths:
  /health:
    get:
      operationId: getHealth
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '422':
          description: Validation error
          content:
            application/json:
              schema:
                type: object
  /data/stream:
    get:
      operationId: streamData
      x-workers-handler-mode: manual
      responses:
        '200':
          description: SSE stream
          content:
            text/event-stream:
              schema:
                type: string
`.trim();

describe('parseOperations — manual mode', () => {
  it('manual op: excluded from strict, present in manual array', () => {
    const { strict, manual } = parseOperations(MANUAL_OP_SPEC);
    expect(strict).toHaveLength(0);
    expect(manual).toHaveLength(1);
    expect(manual[0]?.operationId).toBe('streamData');
  });

  it('mixed: strict op + manual op → strict has 1, manual has 1', () => {
    const { strict, manual } = parseOperations(MIXED_SPEC);
    expect(strict).toHaveLength(1);
    expect(manual).toHaveLength(1);
  });

  it('manual op missing operationId: throws', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /stream:
    get:
      x-workers-handler-mode: manual
      responses:
        '200':
          description: SSE stream
          content:
            text/event-stream:
              schema:
                type: string
`.trim();
    expect(() => parseOperations(spec)).toThrow(/missing operationId/);
  });

  it('invalid x-workers-handler-mode value: throws', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /stream:
    get:
      operationId: streamData
      x-workers-handler-mode: strict
      responses:
        '200':
          description: SSE stream
          content:
            text/event-stream:
              schema:
                type: string
`.trim();
    expect(() => parseOperations(spec)).toThrow(/invalid x-workers-handler-mode/);
    expect(() => parseOperations(spec)).toThrow(/strict/);
    expect(() => parseOperations(spec)).toThrow(/only "manual" is supported/);
  });
});

describe('generateStrictContract — manual operations', () => {
  it('emits MANUAL_OPERATIONS const when manual ops provided', () => {
    const { strict } = parseOperations(MIXED_SPEC);
    const manual: ManualOperationEntry[] = [
      { operationId: 'streamData', path: '/data/stream/{streamId}', method: 'get' },
    ];
    const output = generateStrictContract(strict, OPTIONS, manual);
    expect(output).toContain('export const MANUAL_OPERATIONS');
    expect(output).toContain("operationId: 'streamData'");
    expect(output).toContain("path: '/data/stream/{streamId}'");
    expect(output).toContain("app.get('/health'");
    expect(output).not.toContain("app.get('/data/stream/:streamId'");
    expect(output).toContain('as const');
  });

  it('keeps a parameterized manual operation in OpenAPI form and does not register it', () => {
    const spec = `
openapi: '3.0.3'
info:
  title: Test
  version: 0.0.1
paths:
  /streams/{streamId}:
    get:
      operationId: streamData
      x-workers-handler-mode: manual
`.trim();
    const { strict, manual } = parseOperations(spec);
    expect(strict).toHaveLength(0);
    expect(manual[0]?.path).toBe('/streams/{streamId}');

    const output = generateStrictContract(strict, OPTIONS, manual);
    expect(output).toContain("path: '/streams/{streamId}'");
    expect(output).not.toContain("app.get('/streams/:streamId'");
  });

  it('no MANUAL_OPERATIONS when no manual ops', () => {
    const { strict } = parseOperations(SINGLE_OP_SPEC);
    const output = generateStrictContract(strict, OPTIONS);
    expect(output).not.toContain('MANUAL_OPERATIONS');
  });
});

// ---------------------------------------------------------------------------
// Empty-surface tests
// ---------------------------------------------------------------------------

describe('generateStrictContract — empty surface', () => {
  it('emits a trivial `export {};` module when there are no strict or manual ops', () => {
    const output = generateStrictContract([], OPTIONS, []);

    // Banner + `export {};` only — no imports, no function signatures.
    expect(output).toBe('// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`\nexport {};\n');
  });

  it('empty surface: output contains no `import` statements', () => {
    const output = generateStrictContract([], OPTIONS, []);
    expect(output).not.toContain('import');
  });

  it('empty surface: output does not declare `registerEdgeRoutes`', () => {
    const output = generateStrictContract([], OPTIONS, []);
    expect(output).not.toContain('registerEdgeRoutes');
  });

  it('empty surface (omitted manual arg): same trivial module', () => {
    // Default value for `manual` is []; behaviour must match the explicit form.
    const output = generateStrictContract([], OPTIONS);
    expect(output).toBe('// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`\nexport {};\n');
  });

  it('manual-only surface: emits streamlined module (no operation-derived imports)', () => {
    // When operations=0 but manual>=1, the generator must drop every
    // operation-derived symbol (zod, zValidator, ContentfulStatusCode,
    // result-type aliases) — those produce TS6133/TS2306 with no operations
    // to consume them. It must keep `registerEdgeRoutes` (worker entry
    // templates call it) with underscore-prefixed unused params so
    // `noUnusedParameters` is satisfied.
    const manual: ManualOperationEntry[] = [
      { operationId: 'streamData', path: '/data/stream', method: 'get' },
    ];
    const output = generateStrictContract([], OPTIONS, manual);

    expect(output).toContain('MANUAL_OPERATIONS');

    // Must NOT take the trivial empty-surface fast path.
    expect(output).not.toBe(
      '// GENERATED — DO NOT EDIT — run `pnpm openapi:codegen`\nexport {};\n',
    );

    // No operation-derived symbols leak through.
    expect(output).not.toContain('zValidator');
    expect(output).not.toContain('ContentfulStatusCode');
    expect(output).not.toContain("from 'zod'");

    // `EdgeStrictHandlers` is declared empty (no members).
    expect(output).toContain('export type EdgeStrictHandlers = {\n};');

    // The public `registerEdgeRoutes` API is preserved with underscore-
    // prefixed unused params.
    expect(output).toContain('_app: Hono<AppBindings>');
    expect(output).toContain('_h: EdgeStrictHandlers');
  });
});

// ---------------------------------------------------------------------------
// Named non-2xx responses
// ---------------------------------------------------------------------------

function namedErrorSpec(errorResponse: string, code = '403'): string {
  return `
openapi: '3.0.3'
info:
  title: Test API
  version: 0.0.1
components:
  responses:
    Refused:
      description: Refused
      content:
        application/json:
          schema:
            type: object
    Bodiless:
      description: No body
paths:
  /connect:
    post:
      operationId: connectThing
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
        '${code}':
${errorResponse}
`;
}

const INLINE_JSON = `          description: Refused
          content:
            application/json:
              schema:
                type: object`;

describe('generateStrictContract — named non-2xx responses', () => {
  it.each([
    ['an inline schema', INLINE_JSON],
    ['a $ref to components/responses', `          $ref: '#/components/responses/Refused'`],
  ])('types the arm with the declared schema for %s', (_name, response) => {
    const { strict } = parseOperations(namedErrorSpec(response));
    const output = generateStrictContract(strict, OPTIONS);
    expect(output).toContain(
      `| { status: 403; body: operations['connectThing']['responses'][403]['content']['application/json'] }`,
    );
    expect(output).not.toContain('status: 403; body: z.infer');
    expect(output).toContain(`import type { operations } from './edge.types.js';`);
  });

  it('does not import edge.types when no operation has a named error', () => {
    const { strict } = parseOperations(SINGLE_OP_SPEC);
    expect(generateStrictContract(strict, OPTIONS)).not.toContain('edge.types');
  });

  it.each([
    ['no content', `          description: Refused`],
    ['a $ref to a bodiless response', `          $ref: '#/components/responses/Bodiless'`],
    [
      'non-JSON content',
      `          description: Refused
          content:
            text/plain:
              schema:
                type: string`,
    ],
  ])('refuses a named error with %s', (_name, response) => {
    expect(() => parseOperations(namedErrorSpec(response))).toThrow(
      'Operation "connectThing": 403 response must have application/json content',
    );
  });

  it('refuses a $ref that resolves to nothing', () => {
    expect(() =>
      parseOperations(namedErrorSpec(`          $ref: '#/components/responses/Missing'`)),
    ).toThrow('Operation "connectThing": 403 response must have application/json content');
  });

  it('refuses a wildcard status range', () => {
    expect(() => parseOperations(namedErrorSpec(INLINE_JSON, '4XX'))).toThrow(
      'Operation "connectThing": response code "4XX" is not supported',
    );
  });
});
