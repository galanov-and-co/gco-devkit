/**
 * build — the runtime guard on the scaffolded `issues:*` block (plan phase 7, steps 7.5/7.9).
 *
 * `sync:issues-scripts:check` proves the two generated copies agree with each other. It
 * cannot prove they agree with what `@galanov-and-co/issues` actually WRITES: the generator
 * could be internally consistent while the package's own writer differs in ordering, in
 * command spelling, or in which keys it considers canonical. Only the package, run against a
 * real project, can answer that.
 *
 * So this tier runs `issues install-scripts --check` inside a freshly scaffolded, installed
 * project — the binary resolved through that project's own `node_modules`, from the
 * `catalog:` pin the template rendered. Exit 0 means the package agrees, byte for byte,
 * with what the scaffolder wrote.
 *
 * WHY THIS IS NOT A FIXTURE ASSERTION: a test that writes the block and then checks it
 * proves only that the harness can copy a string. The block here comes from the scaffolder,
 * the checker from the registry-installed package, and neither knows about the other.
 *
 * NO-OP PROOF: `install-scripts --check` on a manifest with no `scripts` key would report
 * ten additions and exit 1, not pass vacuously — so a green here is load-bearing. The
 * negative below makes that explicit: a single mutated command must turn the check red, on
 * a throwaway copy.
 *
 * Reuses globalSetup's `root-only` scaffold. Root-only is the right one: the block is
 * ungated, so the barest project must carry it.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  loadSharedScaffolds,
  requireTier,
  runCommand,
  withMutatedCopy,
  Tier,
  type GeneratedScaffold,
} from '../harness/index.js';

const ISSUES_PACKAGE = '@galanov-and-co/issues';

/** `pnpm exec issues install-scripts --check` in one project directory. */
async function installScriptsCheck(
  projectDir: string,
): Promise<{ exitCode: number; output: string }> {
  const result = await runCommand(
    'pnpm',
    ['exec', 'issues', 'install-scripts', '--check'],
    { cwd: projectDir, timeout: 2 * 60_000 },
  );
  return { exitCode: result.exitCode, output: result.output };
}

describe('scaffolded issues:* block [build]', () => {
  const gate = requireTier(Tier.Build);
  const skip = gate.skip;
  const reason = gate.reason;

  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    if (skip) return;
    ({ rootOnly: scaffold } = await loadSharedScaffolds());
  });

  it.skipIf(skip)(
    `${reason} — the block is present in the scaffolded manifest`,
    async () => {
      const manifest = JSON.parse(
        await readFile(path.join(scaffold.projectDir, 'package.json'), 'utf-8'),
      ) as { scripts: Record<string, string>; devDependencies: Record<string, string> };

      const block = Object.keys(manifest.scripts).filter((name) => name.startsWith('issues:'));
      expect(block.length, 'a component-less scaffold carries no issues:* scripts').toBe(10);
      expect(manifest.devDependencies[ISSUES_PACKAGE]).toBe('catalog:');
    },
  );

  it.skipIf(skip)(
    `${reason} — the catalog pin resolved to an installed package`,
    async () => {
      // `"catalog:"` with a missing or unsatisfiable catalog entry fails at install, and a
      // check run against a package that is not there would error rather than report.
      const installed = JSON.parse(
        await readFile(
          path.join(scaffold.projectDir, 'node_modules', ISSUES_PACKAGE, 'package.json'),
          'utf-8',
        ),
      ) as { version: string };

      expect(installed.version).toMatch(/^\d+\.\d+\.\d+/);
    },
  );

  it.skipIf(skip)(
    `${reason} — \`issues install-scripts --check\` exits 0 against it`,
    async () => {
      const result = await installScriptsCheck(scaffold.projectDir);

      expect(result.exitCode, result.output).toBe(0);
      // The check is vocal about being satisfied; a silent 0 would be indistinguishable
      // from a binary that did nothing.
      expect(result.output).toContain('up to date');
    },
    3 * 60_000,
  );

  it.skipIf(skip)(
    `${reason} — the same check goes red on a mutated command`,
    async () => {
      await withMutatedCopy(scaffold.projectDir, async (copyDir) => {
        const pkgPath = path.join(copyDir, 'package.json');
        const raw = await readFile(pkgPath, 'utf-8');
        await writeFile(
          pkgPath,
          raw.replace('"pnpm exec issues start"', '"pnpm exec issues begin"'),
          'utf-8',
        );

        const result = await installScriptsCheck(copyDir);

        expect(result.exitCode, 'the runtime guard cannot see a wrong command').toBe(1);
        expect(result.output).toContain('issues:start');
      });
    },
    5 * 60_000,
  );
});
