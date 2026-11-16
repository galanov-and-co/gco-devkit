/**
 * UNIT — every `BuildFamily` has its own `build-install-and-typecheck-<family>`
 * file, and every such file registers its own family.
 *
 * A family with no file registers nothing, and the inventory then shows only
 * rows that never appear, not rows lost. Read as text: importing the shared
 * module would load the harness this unit test does not need.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const TESTS_DIR = import.meta.dirname;
const SHARED = 'build-install-and-typecheck.acceptance.shared.ts';
const FILE = /^build-install-and-typecheck-([\w-]+)\.acceptance\.test\.ts$/;

function declaredFamilies(): string[] {
  const text = readFileSync(path.join(TESTS_DIR, SHARED), 'utf8');
  const union = /export type BuildFamily = ([^;]+);/.exec(text)?.[1];
  if (union === undefined) throw new Error(`${SHARED} declares no BuildFamily union`);
  return [...union.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!).sort();
}

const files = readdirSync(TESTS_DIR)
  .filter((f) => FILE.test(f))
  .sort();

describe('build families', () => {
  it('reads a non-empty BuildFamily union', () => {
    expect(declaredFamilies().length).toBeGreaterThan(0);
  });

  it('has exactly one file per family, and no file for a family that is not declared', () => {
    expect(files.map((f) => FILE.exec(f)![1]!).sort()).toEqual(declaredFamilies());
  });

  it.each(files)('%s registers its own family and no other', (file) => {
    const family = FILE.exec(file)![1]!;
    const calls = [
      ...readFileSync(path.join(TESTS_DIR, file), 'utf8').matchAll(
        /registerBuildChecks\('([\w-]+)'\)/g,
      ),
    ];
    expect(calls.map((m) => m[1])).toEqual([family]);
  });
});
