import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { RuleResult } from '../types.js';

/**
 * The new-shape `i18n` block (`maxTier`, no `locales`) is `@galanov-and-co/i18n-cli`'s: its preflight checks the
 * spec, every file `gco-i18n sync` owns and the catalogs, so the doctor runs it rather than repeating it.
 *
 * The doctor runs the PRODUCT's installed `gco-i18n` bin and does not depend on the tool, whose dependencies every
 * product installing the doctor would then carry. No model layer is among them: the tool's `translate` reaches its
 * models through `@galanov-and-co/agent`, an optional peer the tool does not install.
 *
 * The shape test is the tool's own `isNewShape`, repeated here for the same reason.
 */
export function isNewShape(i18n: unknown): boolean {
  return typeof i18n === 'object' && i18n !== null && 'maxTier' in i18n && !('locales' in i18n);
}

const PACKAGE = '@galanov-and-co/i18n-cli';

interface ToolProblem {
  file: string;
  key?: string;
  problem: string;
  fix: string;
  /** `merge-recovery`: the way out of the refusals before it, which the tool's own count leaves out. */
  kind?: string;
}

/**
 * The tool's package.json in the project root's own `node_modules`, where a root devDependency is installed. Nothing
 * above the root counts (a parent checkout's or a stray `~/node_modules`), and neither does `NODE_PATH`, which
 * `pnpm exec` points at the store's hoisted directory, where a workspace sibling can answer.
 */
function findTool(projectRoot: string): string | undefined {
  const candidate = path.join(path.resolve(projectRoot), 'node_modules', PACKAGE, 'package.json');
  return existsSync(candidate) ? candidate : undefined;
}

export function toolPreflight(projectRoot: string): RuleResult[] {
  const manifest = findTool(projectRoot);
  if (manifest === undefined) {
    return [
      {
        resource: 'project',
        file: 'package.json',
        message: `the .gco.spec.json i18n block has the maxTier shape, which ${PACKAGE} checks, and it is not installed`,
        action: `Add ${PACKAGE} to the root devDependencies (pnpm add -D -w ${PACKAGE})`,
      },
    ];
  }
  const { bin } = JSON.parse(readFileSync(manifest, 'utf-8')) as { bin: Record<string, string> };
  const cli = path.join(path.dirname(manifest), bin['gco-i18n'] as string);
  const run = spawnSync(process.execPath, [cli, 'preflight', '--json', '--root', projectRoot], {
    encoding: 'utf-8',
  });
  let problems: ToolProblem[] | undefined;
  try {
    problems = (JSON.parse(run.stdout) as { problems: ToolProblem[] }).problems;
  } catch {
    problems = undefined;
  }
  if ((run.status !== 0 && run.status !== 1) || problems === undefined) {
    return [
      {
        resource: 'project',
        file: '.gco.spec.json',
        message: `gco-i18n preflight did not run (exit ${String(run.status)}): ${(run.stderr || run.error?.message || '').trim()}`,
        action: `Run gco-i18n preflight in the project root and fix what it reports, or reinstall ${PACKAGE}`,
      },
    ];
  }
  return problems.map((p) => ({
    resource: 'project',
    file: p.file,
    message: p.key === undefined ? p.problem : `${p.key}: ${p.problem}`,
    action: p.fix,
    // Not a problem: counted as one, the summary's errors would exceed the tool's own count.
    ...(p.kind === 'merge-recovery' ? { severity: 'warn' as const } : {}),
  }));
}
