/**
 * `openapi-workers-strict-gen` writes `edge.errors.ts`, which the contract imports its error types from, when an
 * operation needs it and the Worker has none.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const PACKAGE_DIR = path.resolve(import.meta.dirname, '..', '..');
const BIN = path.join(PACKAGE_DIR, 'bin', 'openapi-workers-strict-gen.mjs');
const TSC_BIN = path.join(PACKAGE_DIR, 'node_modules', '.bin', 'tsc');
const FIXTURE_DIR = path.join(import.meta.dirname, 'fixtures', 'named-errors');

let worker: string;
let generatedDir: string;
let errorsFile: string;

beforeEach(() => {
  worker = mkdtempSync(path.join(tmpdir(), 'edge-errors-'));
  cpSync(FIXTURE_DIR, worker, { recursive: true });
  generatedDir = path.join(worker, 'src/generated/orval');
  errorsFile = path.join(generatedDir, 'edge.errors.ts');
  rmSync(errorsFile);
  rmSync(path.join(generatedDir, 'edge.strict.gen.ts'));
});

afterEach(() => {
  rmSync(worker, { recursive: true, force: true });
});

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 25_000 });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const generate = () =>
  run(process.execPath, [
    ...[BIN, '--spec', path.join(worker, 'spec.yaml')],
    ...['--zod-import', './edge.zod.js', '--env-import', '../../env.js'],
    ...['--output', path.join(generatedDir, 'edge.strict.gen.ts')],
  ]);

function editSpec(from: string | RegExp, to: string): void {
  const spec = path.join(worker, 'spec.yaml');
  writeFileSync(spec, readFileSync(spec, 'utf8').replaceAll(from, to));
}

describe('openapi-workers-strict-gen — edge.errors.ts', () => {
  // The fixture's types hold no RequestValidationErrorResponse, so this also proves that a schema the spec lacks
  // does not break the file.
  it('writes the missing file, and the Worker type-checks with it', () => {
    const generated = generate();
    expect(generated.status, generated.output).toBe(0);

    const checked = run(TSC_BIN, ['--noEmit', '-p', worker]);
    expect(checked.status, checked.output).toBe(0);
  });

  it('types a 422 by the validation schema when no operation has a default response', () => {
    // The fixture's error schema, renamed in the spec and in the types, and its `default` response made a 422.
    editSpec('ErrorResponse', 'RequestValidationErrorResponse');
    editSpec(/^ {8}default:/gm, '        "422":');
    const types = path.join(generatedDir, 'edge.types.ts');
    writeFileSync(
      types,
      readFileSync(types, 'utf8').replaceAll('ErrorResponse', 'RequestValidationErrorResponse'),
    );
    writeFileSync(
      path.join(worker, 'src/index.ts'),
      `import type { ConnectThingResult } from './generated/orval/edge.strict.gen.js';
export const invalid: ConnectThingResult = { status: 422, body: { code: 'VALIDATION_FAILED', error: 'x' } };
`,
    );
    const generated = generate();
    expect(generated.status, generated.output).toBe(0);

    const checked = run(TSC_BIN, ['--noEmit', '-p', worker]);
    expect(checked.status, checked.output).toBe(0);
  });

  it('leaves a file the Worker already has as it is', () => {
    writeFileSync(errorsFile, '// mine\n');
    const generated = generate();
    expect(generated.status, generated.output).toBe(0);
    expect(readFileSync(errorsFile, 'utf8')).toBe('// mine\n');
  });

  it('writes no file when no operation needs one', () => {
    editSpec(/^ {8}default:[\s\S]*$/gm, '');
    const generated = generate();
    expect(generated.status, generated.output).toBe(0);
    expect(existsSync(errorsFile)).toBe(false);
  });

  it('fails, naming the schema, when the spec does not declare the one the file would read', () => {
    editSpec('ErrorResponse', 'Problem');
    const generated = generate();
    expect(generated.status).not.toBe(0);
    expect(generated.output).toContain('components.schemas.ErrorResponse');
    expect(existsSync(errorsFile)).toBe(false);
  });
});
