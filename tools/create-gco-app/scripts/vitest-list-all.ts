#!/usr/bin/env tsx
/**
 * List every test a vitest config collects, skipped ones included.
 *
 *   tsx scripts/vitest-list-all.ts <config> <out.json>
 *
 * `vitest list` drops a test whose collected state is skipped, so a test
 * gated off by a missing capability (`it.skipIf(gate.skip)`) vanishes from
 * its output. The parity inventory must not depend on which tools the
 * machine has: a runner without Go would list fewer tests than a laptop with
 * it. This collects through vitest's Node API and keeps every test.
 *
 * Writes `[{ name, file, projectName? }]`, the shape `vitest list --json`
 * writes. A collection error fails the run, as it fails `vitest list`.
 */

import { writeFile } from 'node:fs/promises';
import { createVitest } from 'vitest/node';

interface ListedTest {
  name: string;
  file: string;
  projectName?: string;
}

async function main(config: string | undefined, out: string | undefined): Promise<number> {
  if (!config || !out) {
    console.error('usage: vitest-list-all.ts <config> <out.json>');
    return 2;
  }
  // What `vitest list` sets before it creates its instance.
  process.env['TEST'] = 'true';
  process.env['VITEST'] = 'true';
  process.env['NODE_ENV'] ??= 'test';
  const vitest = await createVitest('test', { config, watch: false, run: true });
  try {
    // Run the files to collect them, as `vitest list --no-static-parse` does: a static parse keeps a test's name as
    // its source text, so a name built at run time (`installs (${mode})`) is not the name the run gives it.
    const { testModules } = await vitest.collect(undefined, { staticParse: false });
    let failed = false;
    const listed: ListedTest[] = [];
    for (const testModule of testModules) {
      const suites = [testModule, ...testModule.children.allSuites()];
      for (const suite of suites) {
        for (const error of suite.errors()) {
          failed = true;
          console.error(`${testModule.moduleId}: ${error.message}`);
        }
      }
      for (const test of testModule.children.allTests()) {
        const entry: ListedTest = { name: test.fullName, file: test.module.moduleId };
        if (test.project.name) entry.projectName = test.project.name;
        listed.push(entry);
      }
    }
    if (failed) return 1;
    await writeFile(out, JSON.stringify(listed));
    return 0;
  } finally {
    await vitest.close();
  }
}

main(process.argv[2], process.argv[3]).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  },
);
