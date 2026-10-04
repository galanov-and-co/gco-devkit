/**
 * The pseudo-filled fixture: a scaffold whose every shipped language holds every key, written by this checkout's
 * `gco-i18n` translate run on its fake client, which calls no model.
 *
 * A fresh scaffold's catalogs are empty until a product's first translate run (decisions.md PD-32), so it fails
 * `gco-i18n check` (the `i18n-check` pre-commit hook refuses the first commit) and its static build, where `t`
 * throws on a missing key, fails too. A row that needs either green fills the catalogs first, over the scaffold's
 * own unmodified language set: narrowing the spec instead would remove what scope shrink and the build compare.
 */
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';
import { runCommand } from './exec.js';

/** What the fake translate run reported: model calls (the fake's) and catalogs written. */
export interface PseudoFillSummary {
  readonly calls: number;
  readonly written: number;
}

/**
 * Fills every language's missing keys under `projectRoot/i18n/`. The run's script is written to `scratchDir`
 * (outside the project, so it never lands in a commit) and removed after. Throws on a run problem, and when the
 * run wrote nothing, which on a fresh scaffold means it filled nothing.
 */
export async function pseudoFill(projectRoot: string, scratchDir: string): Promise<PseudoFillSummary> {
  const source = path.join(DEVKIT_ROOT, 'tools', 'i18n-cli', 'src', 'translate');
  const script = path.join(scratchDir, `pseudo-fill-${process.pid}-${Date.now()}.mts`);
  await writeFile(
    script,
    [
      `import { translate } from ${JSON.stringify(path.join(source, 'run.ts'))};`,
      `import { fakeClient } from ${JSON.stringify(path.join(source, 'client.ts'))};`,
      "const cell = { row: 'default', provider: 'claude', model: 'fake', effort: 'high' } as const;",
      `const result = await translate(${JSON.stringify(projectRoot)}, { client: fakeClient(), cells: { translator: cell, reviewer: cell } });`,
      'if (result.problems.length > 0) throw new Error(JSON.stringify(result.problems));',
      'console.log(JSON.stringify({ calls: result.calls, written: result.written.length }));',
    ].join('\n'),
    'utf-8',
  );
  try {
    const tsx = path.join(PACKAGE_ROOT, 'node_modules', '.bin', 'tsx');
    const result = await runCommand(tsx, [script], { cwd: projectRoot, timeout: 5 * 60_000 });
    if (result.exitCode !== 0) {
      throw new Error(`the fake translate run failed:\n${result.output.slice(-3000)}`);
    }
    const summary = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as PseudoFillSummary;
    if (!(summary.written > 0)) {
      throw new Error(`the fake translate run wrote no catalog:\n${result.output.slice(-3000)}`);
    }
    return summary;
  } finally {
    await rm(script, { force: true });
  }
}
