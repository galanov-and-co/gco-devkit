# @packages/openapi-toolkit

CLI tools for the OpenAPI code generation pipeline. Runs manifest-driven codegen across all consumers, enforces manifest coverage, and generates strict contract layers for Cloudflare Workers.

## Bins

| Command | Description |
|---|---|
| `openapi-check-origin <origin>` | Runs `configure({ origin })`'s own check: exits 0 on an origin the client accepts, 1 with the client's message on one it refuses |
| `openapi-codegen` | Runs (or checks) codegen for all components declared in `packages/openapi/config.yaml` |
| `openapi-manifest-check` | Verifies every component with a codegen target in `packages/openapi/config.yaml` is covered |
| `openapi-workers-strict-gen` | Generates the strict contract layer (`strict-contract.ts`) for a Cloudflare Workers service |

## Install

orval is a peer: declare `orval` beside `@galanov-and-co/openapi-toolkit` (create-gco-app scaffolds declare `orval: catalog:`).

## Usage

These commands are invoked via root-level scripts defined in the monorepo's `package.json`:

```bash
# Run codegen for all consumers
pnpm openapi:codegen

# Check that generated files are up to date (CI mode)
pnpm openapi:codegen:check

# Verify manifest coverage (runs directly in CI via the bin entry point)
pnpm tsx packages/openapi-toolkit/bin/openapi-manifest-check.ts
```

For Workers strict contract generation, the command is run per-service via the `orval-codegen.mjs` script in the Workers service directory. The contract imports its 422 and `default` error types from `edge.errors.ts` beside it. When an operation needs that file and it is missing, the command writes it from the spec's `RequestValidationErrorResponse` and `ErrorResponse` schemas, failing when a needed one is not declared. It never changes a file that exists.

## Upgrading

- **To 4.0.0:** run `pnpm openapi:codegen` to regenerate clients; a stale `client.ts` fails to compile. In fetch mode, a non-2xx no longer rejects: branch on `result.status`, read `result.data?.code`, and keep `catch` for network failures. React-query clients still reject, now with `ApiError`. In a strict Worker, a named error needs `application/json` or manual mode, and when an operation has one, its `default` arm no longer accepts a declared status or a plain `number`. Coming from 2.x, also declare `orval` `^8.46.0` in every importer of the toolkit.
- **To 3.0.0:** orval is a peer: declare it as [Install](#install) says. Left undeclared, pnpm and npm install the newest orval in the peer range rather than the version your project pins.
- **To 2.2.0:** after upgrading, run `pnpm openapi:codegen` once, so that later services' committed stubs are regenerated.

## Source

Bin entry points in `bin/` are thin wrappers that invoke the corresponding `src/` module:

| File | Purpose |
|---|---|
| `bin/openapi-build.ts` | Entry point for `openapi-build` (lint → bundle → merge) |
| `bin/openapi-codegen.ts` | Entry point for `openapi-codegen` |
| `bin/openapi-manifest-check.ts` | Entry point for `openapi-manifest-check` |
| `bin/openapi-workers-strict-gen.ts` | Entry point for `openapi-workers-strict-gen` |
| `src/run-codegen.ts` | Config-driven runner logic |
| `src/run-codegen-lib.ts` | Component resolution, compliance validation |
| `src/generate-client-codegen.ts` | Calls-driven client codegen orchestration |
| `src/generate-client-codegen-lib.ts` | Client Orval config and client.ts template |
| `src/config-parser.ts` | Parser and validator for config.yaml |
| `src/config-types.ts` | TypeScript types for config.yaml |
| `src/client.ts` | `createClient` runtime (Orval mutator factory) |
| `src/check-manifest-coverage.ts` | CI divergence check logic |
| `src/check-manifest-coverage-lib.ts` | Service discovery and coverage helpers |
| `src/workers-strict-gen.ts` | Strict contract CLI |
| `src/workers-strict-gen-lib.ts` | Strict contract generation logic |

## Development

```bash
# Run all quality gates
pnpm quality:local

# Run tests only
pnpm test:all
```
