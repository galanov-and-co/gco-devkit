/**
 * The partition guard for the `templates` vitest project.
 *
 * `vitest.config.ts` collects template unit tests by whole-tree glob, so a new
 * one is picked up by default and fails loudly if it cannot run. This closes the
 * other direction: a template test that is in NEITHER bucket — not collected,
 * not declared unrunnable — is silently unrun, which is the exact state R19
 * describes and is invisible in a green run.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DEVKIT_RUNNABLE_TEMPLATE_TREES,
  JEST_TEMPLATE_TREES,
  NEEDS_THE_GENERATED_PROJECT,
  TEMPLATE_UNIT_TEST_INCLUDE,
} from './template-unit-tests.js';

const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../..');

/**
 * Every `*.unit.test.{ts,tsx}` under `templates/`, package-relative and POSIX.
 *
 * `.eta` files are excluded by the extension test, and correctly: an
 * `env.unit.test.ts.eta` is an unrendered template, not a test — it has no
 * runnable form until a project is generated from it.
 */
async function templateUnitTests(): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue;
        await walk(abs);
      } else if (/\.unit\.test\.tsx?$/.test(entry.name)) {
        found.push(path.relative(PACKAGE_ROOT, abs).split(path.sep).join('/'));
      }
    }
  }
  await walk(path.join(PACKAGE_ROOT, 'templates'));
  return found.sort();
}

const under = (file: string, tree: string): boolean => file.startsWith(`${tree}/`);

describe('template unit tests are partitioned, with no file in neither bucket', () => {
  it('accounts for every template unit test exactly once', async () => {
    const files = await templateUnitTests();
    expect(
      files.length,
      'no template unit tests found — the guard is not reading anything',
    ).toBeGreaterThan(10);

    const unaccounted: string[] = [];
    const doubleBooked: string[] = [];
    for (const file of files) {
      const buckets = [
        DEVKIT_RUNNABLE_TEMPLATE_TREES.some((t) => under(file, t)) &&
          !(file in NEEDS_THE_GENERATED_PROJECT),
        file in NEEDS_THE_GENERATED_PROJECT,
        JEST_TEMPLATE_TREES.some((t) => under(file, t)),
      ].filter(Boolean).length;
      if (buckets === 0) unaccounted.push(file);
      if (buckets > 1) doubleBooked.push(file);
    }

    expect(
      unaccounted,
      'these template unit tests are in NO bucket: devkit does not collect them ' +
        'and nothing records why. Add the tree to DEVKIT_RUNNABLE_TEMPLATE_TREES, ' +
        'or the file to NEEDS_THE_GENERATED_PROJECT with the dependency that ' +
        'puts it there.',
    ).toEqual([]);
    expect(
      doubleBooked,
      'these template unit tests are in more than one bucket, so which one runs ' +
        'them depends on glob order rather than on the declaration',
    ).toEqual([]);
  });

  it('declares no exclusion for a file that no longer exists', async () => {
    // A stale entry reads as "we thought about this one" while excluding
    // nothing, and it survives the rename that made it stale.
    const files = new Set(await templateUnitTests());
    expect(
      Object.keys(NEEDS_THE_GENERATED_PROJECT).filter((f) => !files.has(f)),
      'NEEDS_THE_GENERATED_PROJECT names a file that is not there any more',
    ).toEqual([]);
  });

  it('gives every exclusion a reason naming what it needs', () => {
    for (const [file, reason] of Object.entries(NEEDS_THE_GENERATED_PROJECT)) {
      // A reason with no backticked package name is a shrug, not a reason: the
      // next reader has to re-derive whether the exclusion is still true.
      expect(reason, file).toMatch(/`[^`]+`/);
    }
  });

  it('keeps the mobile template out of the vitest includes', () => {
    // Not a dependency problem: mobile's tests are Jest (jest-expo, React
    // Native, `@testing-library/react-native`) and only run inside a scaffolded
    // app. A blanket `templates/**` glob collects them and breaks at import.
    for (const glob of TEMPLATE_UNIT_TEST_INCLUDE) {
      for (const jestTree of JEST_TEMPLATE_TREES) {
        expect(glob.startsWith(`${jestTree}/`)).toBe(false);
      }
    }
  });
});
