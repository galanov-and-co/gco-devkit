/**
 * Shared library for workers-strict-gen.ts — exported for unit testing.
 *
 * Reads an OpenAPI YAML spec, validates each operation for v2 scope constraints,
 * and emits a TypeScript strict contract file (`edge.strict.gen.ts`).
 *
 * v2 additions over v1:
 * - Path parameters (derives {Pascal}Params symbol from Orval)
 * - Request body (derives {Pascal}Body symbol from Orval)
 * - Discriminated union response type { status, body } for all response codes
 * - `default` maps to ErrorResponse, 422 to RequestValidationError, and any other named non-2xx code to the schema
 *   the spec declares for it, read from openapi-typescript's `operations` in `edge.types.ts`
 */

import { load } from 'js-yaml';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type ResponseCode = number | 'default';

export interface OperationEntry {
  operationId: string;
  path: string;
  method: string;
  hasQueryParams: boolean;
  queryParamsSymbol: string;
  hasPathParams: boolean;
  pathParamsSymbol: string;
  hasBody: boolean;
  bodySymbol: string;
  responseCodes: ResponseCode[];
  responseSymbol: string;
  successStatus: number;
}

export interface GeneratorOptions {
  /** e.g. './edge.zod.js' */
  zodImportPath: string;
  /** e.g. '../../env.js' */
  envImportPath: string;
}

export interface ManualOperationEntry {
  operationId: string;
  path: string;
  method: string;
}

export interface ParseResult {
  strict: OperationEntry[];
  manual: ManualOperationEntry[];
}

// ---------------------------------------------------------------------------
// Internal OpenAPI shape types
// ---------------------------------------------------------------------------

interface OpenApiSpec {
  paths?: Record<string, PathItem>;
  components?: { responses?: Record<string, ResponseObject>; schemas?: Record<string, unknown> };
}

interface PathItem {
  get?: Operation;
  post?: Operation;
  put?: Operation;
  patch?: Operation;
  delete?: Operation;
  head?: Operation;
  options?: Operation;
  trace?: Operation;
}

interface Operation {
  operationId?: string;
  parameters?: Parameter[];
  requestBody?: unknown;
  responses?: Record<string, ResponseObject | null>;
  'x-workers-handler-mode'?: string;
}

interface Parameter {
  in: string;
  name: string;
}

interface ResponseObject {
  $ref?: string;
  content?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'] as const;

// v2 assumption: operationIds in edge.yaml are camelCase (enforced by the upstream
// operationId lint in packages/openapi). Capitalizing the first character is sufficient
// to match Orval's symbol-naming convention for camelCase identifiers.
function capitalizeFirst(operationId: string): string {
  return operationId.charAt(0).toUpperCase() + operationId.slice(1);
}

function is2xx(code: string): boolean {
  const n = parseInt(code, 10);
  return n >= 200 && n <= 299;
}

/** True for a numeric non-2xx code other than 422: the codes typed from the spec's own schema. */
function isNamedError(code: ResponseCode, successStatus: number): code is number {
  return code !== 'default' && code !== successStatus && code !== 422;
}

function resolveResponse(spec: OpenApiSpec, response: ResponseObject | null | undefined) {
  const prefix = '#/components/responses/';
  if (!response?.$ref?.startsWith(prefix)) return response;
  return spec.components?.responses?.[response.$ref.slice(prefix.length)];
}

function parseResponseCode(code: string): ResponseCode {
  if (code === 'default') return 'default';
  return parseInt(code, 10);
}

// ---------------------------------------------------------------------------
// parseOperations
// ---------------------------------------------------------------------------

/**
 * Parse an OpenAPI YAML string into operation entries.
 * Throws a descriptive error for any unsupported shape.
 */
export function parseOperations(specContent: string): ParseResult {
  const spec = load(specContent) as OpenApiSpec;
  const paths = spec?.paths ?? {};
  const entries: OperationEntry[] = [];
  const manualEntries: ManualOperationEntry[] = [];

  for (const [path, pathItem] of Object.entries(paths)) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (!operation) continue;

      const handlerMode = operation['x-workers-handler-mode'];
      if (handlerMode !== undefined) {
        if (handlerMode !== 'manual') {
          throw new Error(
            `Operation "${operation.operationId ?? `${method.toUpperCase()} ${path}`}": invalid x-workers-handler-mode value "${handlerMode}" (only "manual" is supported)`,
          );
        }
        // manual mode: still require operationId
        if (!operation.operationId) {
          throw new Error(`Operation at ${method.toUpperCase()} ${path}: missing operationId`);
        }
        manualEntries.push({
          operationId: operation.operationId,
          path,
          method,
        });
        continue;
      }

      // (a) missing operationId
      if (!operation.operationId) {
        throw new Error(`Operation at ${method.toUpperCase()} ${path}: missing operationId`);
      }
      const operationId = operation.operationId;
      const pascal = capitalizeFirst(operationId);

      // Gather parameters
      const params = operation.parameters ?? [];
      const hasQueryParams = params.some((p) => p.in === 'query');
      const hasPathParams = params.some((p) => p.in === 'path');

      // Detect request body
      const hasBody = operation.requestBody !== undefined && operation.requestBody !== null;

      // Gather response codes
      const responses = operation.responses ?? {};
      const codes = Object.keys(responses);

      const twxxCodes = codes.filter(is2xx);

      // (c) zero 2xx response codes
      if (twxxCodes.length === 0) {
        throw new Error(`Operation "${operationId}": no 2xx response code defined`);
      }

      // (b) more than one 2xx response code
      if (twxxCodes.length > 1) {
        throw new Error(
          `Operation "${operationId}": more than one 2xx response code (${twxxCodes.join(', ')})`,
        );
      }

      const successCode = twxxCodes[0]!;
      const successStatus = parseInt(successCode, 10);

      // (e) non-application/json content type on 2xx response
      const successResponse = responses[successCode];
      const content = successResponse?.content;
      if (!content || !('application/json' in content)) {
        throw new Error(
          `Operation "${operationId}": 2xx response must have application/json content`,
        );
      }

      // Collect all response codes
      for (const code of codes) {
        if (code !== 'default' && !/^\d{3}$/.test(code)) {
          throw new Error(`Operation "${operationId}": response code "${code}" is not supported`);
        }
      }
      const responseCodes: ResponseCode[] = codes.map(parseResponseCode);

      // (f) a named error is typed from its JSON schema, and the route answers it with c.json
      for (const code of codes) {
        const parsed = parseResponseCode(code);
        if (!isNamedError(parsed, successStatus)) continue;
        const declared = resolveResponse(spec, responses[code])?.content;
        if (!declared || !('application/json' in declared)) {
          throw new Error(
            `Operation "${operationId}": ${code} response must have application/json content ` +
              `(or set x-workers-handler-mode: manual)`,
          );
        }
      }

      entries.push({
        operationId,
        path,
        method,
        hasQueryParams,
        queryParamsSymbol: `${pascal}QueryParams`,
        hasPathParams,
        pathParamsSymbol: `${pascal}Params`,
        hasBody,
        bodySymbol: `${pascal}Body`,
        responseCodes,
        responseSymbol: `${pascal}Response`,
        successStatus,
      });
    }
  }

  return { strict: entries, manual: manualEntries };
}

// ---------------------------------------------------------------------------
// edge.errors.ts
// ---------------------------------------------------------------------------

/** The error types the contract imports from `edge.errors.ts`, each with the schema it reads. */
const ERROR_TYPE_SCHEMAS = {
  RequestValidationError: 'RequestValidationErrorResponse',
  ErrorResponse: 'ErrorResponse',
} as const;

type ErrorTypeName = keyof typeof ERROR_TYPE_SCHEMAS;

/** The types `operations` need: a 422 and a `default` response. A named code is typed from its own schema. */
function neededErrorTypes(operations: OperationEntry[]): ErrorTypeName[] {
  const declares = (code: ResponseCode) => operations.some((op) => op.responseCodes.includes(code));
  const names: ErrorTypeName[] = [];
  if (declares(422)) names.push('RequestValidationError');
  if (declares('default')) names.push('ErrorResponse');
  return names;
}

/**
 * The source of the `edge.errors.ts` the contract of `operations` imports, or undefined when it imports none.
 * Throws when the spec does not declare a schema the contract needs.
 *
 * The file is written once and then belongs to the Worker, so it holds both types from the start, and a type whose
 * schema the spec does not declare yet is `never` until it does.
 */
export function generateErrorTypes(
  specContent: string,
  operations: OperationEntry[],
): string | undefined {
  const needed = neededErrorTypes(operations);
  if (needed.length === 0) return undefined;

  const schemas = (load(specContent) as OpenApiSpec).components?.schemas ?? {};
  for (const name of needed) {
    const schema = ERROR_TYPE_SCHEMAS[name];
    if (!Object.hasOwn(schemas, schema)) {
      throw new Error(
        `The contract needs the error type ${name}, but the spec declares no components.schemas.${schema}: ` +
          `declare it, or write edge.errors.ts beside the contract, exporting ${name}`,
      );
    }
  }

  const type = (name: ErrorTypeName) =>
    `export type ${name} = Schemas extends { ${ERROR_TYPE_SCHEMAS[name]}: infer T } ? T : never;\n`;
  return (
    `// The error types \`edge.strict.gen.ts\` imports. \`pnpm openapi:codegen\` writes this file when it is missing\n` +
    `// and never changes it afterwards: commit it, and edit it freely. A type is \`never\` while the spec declares no\n` +
    `// schema for it.\n` +
    `import type { components } from './edge.types.js';\n` +
    `\n` +
    `type Schemas = components['schemas'];\n` +
    `\n` +
    type('ErrorResponse') +
    type('RequestValidationError')
  );
}

// ---------------------------------------------------------------------------
// generateStrictContract
// ---------------------------------------------------------------------------

/**
 * Emit the TypeScript strict contract source from a list of operation entries.
 */
export function generateStrictContract(
  operations: OperationEntry[],
  options: GeneratorOptions,
  manual: ManualOperationEntry[] = [],
): string {
  // Operations-empty fast paths. When there are no strict operations, every
  // operation-derived symbol (`z` import, zod symbol block, errors import,
  // `ContentfulStatusCode`, `zValidator`, `EdgeStrictHandlers` members,
  // result-type aliases, route registrations) collapses to nothing —
  // emitting them anyway leaves them unused (TS6133) and the empty zod
  // import would point at a non-module empty file (TS2306). Split by manual
  // presence:
  //   - operations=0 && manual=0  → trivial `export {};` module.
  //   - operations=0 && manual>=1 → streamlined module that keeps the
  //     `registerEdgeRoutes` public API (worker entry templates call it)
  //     with underscore-prefixed unused params, and the `MANUAL_OPERATIONS`
  //     const that surfaces the manual handler table.
  const banner = `// GENERATED — DO NOT EDIT — run \`pnpm openapi:codegen\`\n`;
  if (operations.length === 0) {
    if (manual.length === 0) {
      return banner + `export {};\n`;
    }
    const { envImportPath } = options;
    const manualConstOnly =
      `\nexport const MANUAL_OPERATIONS = [\n` +
      manual
        .map(
          (op) =>
            `  { operationId: '${op.operationId}', path: '${op.path}', method: '${op.method}' },`,
        )
        .join('\n') +
      `\n] as const;\n`;
    return (
      banner +
      `import type { Hono } from 'hono';\n` +
      `import type { AppBindings } from '${envImportPath}';\n` +
      `\n` +
      `export type EdgeStrictHandlers = {\n};\n` +
      `\n` +
      `export function registerEdgeRoutes(_app: Hono<AppBindings>, _h: EdgeStrictHandlers): void {\n` +
      `}\n` +
      manualConstOnly
    );
  }

  const { zodImportPath, envImportPath } = options;

  const usesNamedErrors = operations.some((op) =>
    op.responseCodes.some((c) => isNamedError(c, op.successStatus)),
  );

  // Collect all symbols to import from the Zod module
  const zodSymbols: string[] = [];
  for (const op of operations) {
    if (op.hasQueryParams) {
      zodSymbols.push(op.queryParamsSymbol);
    }
    if (op.hasPathParams) {
      zodSymbols.push(op.pathParamsSymbol);
    }
    if (op.hasBody) {
      zodSymbols.push(op.bodySymbol);
    }
    zodSymbols.push(op.responseSymbol);
  }

  const zodImportLines = zodSymbols.map((s) => `  ${s},`).join('\n');

  const errorTypeNames = neededErrorTypes(operations);
  const errorsImportLine =
    errorTypeNames.length > 0
      ? `import type { ${errorTypeNames.join(', ')} } from './edge.errors.js';\n`
      : '';
  const operationsImportLine = usesNamedErrors
    ? `import type { operations } from './edge.types.js';\n`
    : '';

  // Result type aliases (discriminated union per operation)
  const resultTypeAliases = operations
    .map((op) => {
      const pascal = capitalizeFirst(op.operationId);
      const resultTypeName = `${pascal}Result`;

      const arms: string[] = [];

      // 2xx arm
      arms.push(`  | { status: ${op.successStatus}; body: z.infer<typeof ${op.responseSymbol}> }`);

      // 422 arm (if present)
      if (op.responseCodes.includes(422)) {
        arms.push(`  | { status: 422; body: RequestValidationError }`);
      }

      // default/other non-2xx arms (excluding 422, which is handled above)
      const otherCodes = op.responseCodes.filter((c) => c !== op.successStatus && c !== 422);
      for (const code of otherCodes) {
        if (code === 'default') {
          // Generic fallback: ErrorResponse. With a named error, `number` would also match that status and let the
          // fallback body through, so every declared code is excluded.
          const declared = op.responseCodes.filter((c) => c !== 'default');
          const status = declared.some((c) => isNamedError(c, op.successStatus))
            ? `Exclude<ContentfulStatusCode, ${declared.join(' | ')}>`
            : 'number';
          arms.push(`  | { status: ${status}; body: ErrorResponse }`);
        } else {
          // Named numeric non-2xx code: the schema the spec declares for this response
          arms.push(
            `  | { status: ${code}; body: operations['${op.operationId}']['responses'][${code}]['content']['application/json'] }`,
          );
        }
      }

      return `export type ${resultTypeName} =\n${arms.join('\n')};`;
    })
    .join('\n\n');

  // Handler type members
  const handlerMembers = operations
    .map((op) => {
      const pascal = capitalizeFirst(op.operationId);
      const resultTypeName = `${pascal}Result`;
      const reqProps: string[] = [];
      if (op.hasQueryParams) {
        reqProps.push(`    query: z.infer<typeof ${op.queryParamsSymbol}>;`);
      }
      if (op.hasPathParams) {
        reqProps.push(`    params: z.infer<typeof ${op.pathParamsSymbol}>;`);
      }
      if (op.hasBody) {
        reqProps.push(`    body: z.infer<typeof ${op.bodySymbol}>;`);
      }
      if (reqProps.length > 0) {
        return (
          `  ${op.operationId}: (req: {\n` +
          `${reqProps.join('\n')}\n` +
          `  }) => Promise<${resultTypeName}>;`
        );
      }
      return `  ${op.operationId}: () => Promise<${resultTypeName}>;`;
    })
    .join('\n');

  // Route registrations
  const routeRegistrations = operations
    .map((op) => {
      const validators: string[] = [];
      if (op.hasPathParams) {
        validators.push(`zValidator('param', ${op.pathParamsSymbol})`);
      }
      if (op.hasQueryParams) {
        validators.push(`zValidator('query', ${op.queryParamsSymbol})`);
      }
      if (op.hasBody) {
        validators.push(`zValidator('json', ${op.bodySymbol})`);
      }

      const validatorArgs = validators.length > 0 ? `, ${validators.join(', ')}` : '';
      const honoPath = op.path.replace(/\{([^{}]+)\}/g, ':$1');
      const methodCall = `app.${op.method}('${honoPath}'${validatorArgs}, async (c) => {`;

      const reqArgProps: string[] = [];
      if (op.hasPathParams) {
        reqArgProps.push(`      params: c.req.valid('param'),`);
      }
      if (op.hasQueryParams) {
        reqArgProps.push(`      query: c.req.valid('query'),`);
      }
      if (op.hasBody) {
        reqArgProps.push(`      body: c.req.valid('json'),`);
      }

      let handlerCall: string;
      if (reqArgProps.length > 0) {
        handlerCall =
          `    const result = await h.${op.operationId}({\n` +
          `${reqArgProps.join('\n')}\n` +
          `    });`;
      } else {
        handlerCall = `    const result = await h.${op.operationId}();`;
      }

      return (
        `  ${methodCall}\n` +
        `${handlerCall}\n` +
        `    return c.json(result.body, result.status as ContentfulStatusCode);\n` +
        `  });`
      );
    })
    .join('\n');

  const manualConst =
    manual.length > 0
      ? `\nexport const MANUAL_OPERATIONS = [\n` +
        manual
          .map(
            (op) =>
              `  { operationId: '${op.operationId}', path: '${op.path}', method: '${op.method}' },`,
          )
          .join('\n') +
        `\n] as const;\n`
      : '';

  return (
    `// GENERATED — DO NOT EDIT — run \`pnpm openapi:codegen\`\n` +
    `import type { z } from 'zod';\n` +
    `import type { Hono } from 'hono';\n` +
    `import type { ContentfulStatusCode } from 'hono/utils/http-status';\n` +
    `import type { AppBindings } from '${envImportPath}';\n` +
    // The generated file lives in src/generated/orval/ within a Workers service
    // whose openapi-validator lives at middleware/ (two levels up).
    `import { zValidator } from '../../middleware/openapi-validator.js';\n` +
    errorsImportLine +
    operationsImportLine +
    `import {\n` +
    `${zodImportLines}\n` +
    `} from '${zodImportPath}';\n` +
    `\n` +
    `${resultTypeAliases}\n` +
    `\n` +
    `export type EdgeStrictHandlers = {\n` +
    `${handlerMembers}\n` +
    `};\n` +
    `\n` +
    `export function registerEdgeRoutes(app: Hono<AppBindings>, h: EdgeStrictHandlers): void {\n` +
    `${routeRegistrations}\n` +
    `}\n` +
    manualConst
  );
}
