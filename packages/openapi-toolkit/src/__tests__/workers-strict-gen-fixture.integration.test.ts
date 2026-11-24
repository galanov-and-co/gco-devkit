/**
 * Negative fixture test for workers-strict-gen.
 *
 * Verifies that when a handler object implementing EdgeStrictHandlers is missing
 * a required operation (getBeta), TypeScript emits a compile error that identifies
 * the missing property by name.
 *
 * The fixture at fixtures/missing-handler/src/index.ts satisfies EdgeStrictHandlers
 * with only getAlpha — getBeta is intentionally omitted to trigger tsc failure.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { generateStrictContract, parseOperations } from '../workers-strict-gen-lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'missing-handler');
// Resolve the package-root tsc binary to avoid picking up a global TypeScript install.
const TSC_BIN = path.resolve(__dirname, '../../node_modules/.bin/tsc');
// Each spawn below is bounded so a wedged tsc reports ETIMEDOUT with its own
// output attached, instead of being killed by vitest with nothing to read. 30 s,
// not 60 s: the rule in `vitest.integration.config.ts` is that the enclosing
// budget covers the sum of a test's inner spawn timeouts, and one spawn per test
// at 30 s leaves that 60 s strictly larger rather than exactly equal. These tsc
// runs over the small fixtures here take well under a second (measured 0.3–0.7 s
// per test).
const TSC_TIMEOUT_MS = 30_000;

describe('workers-strict-gen — missing handler fixture', () => {
  it('tsc reports an error for the missing getBeta handler', () => {
    const result = spawnSync(TSC_BIN, ['--noEmit', '-p', FIXTURE_DIR], {
      encoding: 'utf8',
      timeout: TSC_TIMEOUT_MS,
    });

    expect(result.status).not.toBe(0);

    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(output).toContain('getBeta');
  });
});

describe('workers-strict-gen — manual handler fixture', () => {
  it('tsc passes when manual op is absent from EdgeStrictHandlers', () => {
    const MANUAL_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'manual-handler');
    const result = spawnSync(TSC_BIN, ['--noEmit', '-p', MANUAL_FIXTURE_DIR], {
      encoding: 'utf8',
      timeout: TSC_TIMEOUT_MS,
    });

    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(result.status, output).toBe(0);
  });
});

describe('workers-strict-gen — manual-only fixture', () => {
  // Guards the corner where operations=0 but manual>=1. The streamlined
  // emission must satisfy `noUnusedLocals` / `noUnusedParameters` /
  // `verbatimModuleSyntax` — none of which the unit-level shape assertions
  // can prove on their own.
  it('tsc passes on the streamlined manual-only emission', () => {
    const MANUAL_ONLY_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'manual-only');
    const result = spawnSync(TSC_BIN, ['--noEmit', '-p', MANUAL_ONLY_FIXTURE_DIR], {
      encoding: 'utf8',
      timeout: TSC_TIMEOUT_MS,
    });

    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(result.status, output).toBe(0);
  });
});

describe('workers-strict-gen — named error fixture', () => {
  const NAMED_FIXTURE_DIR = path.join(__dirname, 'fixtures', 'named-errors');

  it('the committed contract is what the generator emits for the spec', () => {
    const { strict, manual } = parseOperations(
      readFileSync(path.join(NAMED_FIXTURE_DIR, 'spec.yaml'), 'utf8'),
    );
    const emitted = generateStrictContract(
      strict,
      { zodImportPath: './edge.zod.js', envImportPath: '../../env.js' },
      manual,
    );
    expect(emitted).toBe(
      readFileSync(path.join(NAMED_FIXTURE_DIR, 'src/generated/orval/edge.strict.gen.ts'), 'utf8'),
    );
  });

  // src/index.ts returns the declared error bodies with no cast, and holds a
  // `@ts-expect-error` on a success body and on the `default` body at 403, and returns an undeclared status through
  // `default`, so tsc fails in either direction.
  it('tsc accepts each declared error body and refuses the success body', () => {
    const result = spawnSync(TSC_BIN, ['--noEmit', '-p', NAMED_FIXTURE_DIR], {
      encoding: 'utf8',
      timeout: TSC_TIMEOUT_MS,
    });
    const output = (result.stdout ?? '') + (result.stderr ?? '');
    expect(result.status, output).toBe(0);
  });
});
