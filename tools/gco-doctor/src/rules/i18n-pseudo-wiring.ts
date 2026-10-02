import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import type { Component } from '../manifest.js';
import type { RuleResult } from '../types.js';

/**
 * The pseudo-locale gates of a maxTier-shape product, wired or not (decisions.md PD-111 gap 1). Each gate is off
 * until the product turns it on, so a removed sweep or caller leaves every job green: this is what reports it.
 *
 * - The `en-XA` and `ar-XB` sweep of every frontend is one file at the product root, `e2e/i18n-sweep.e2e.test.ts`,
 *   which the e2e workflow runs.
 * - The pseudo scan runs only where a workflow calls gco-devkit's reusable with `enable-pseudo-scan: true` for the
 *   component: a frontend's CI and production deploy, a Worker's CI and deploy, a mobile app's CI.
 *
 * A caller is matched by the reusable it calls (the file name, at any owner and ref) and the inputs it passes, never
 * by its own file name, which a product may change.
 */
export const SWEEP_FILE = 'e2e/i18n-sweep.e2e.test.ts';

const INPUT = 'enable-pseudo-scan';

interface Gate {
  readonly reusable: string;
  /** The input naming the component's directory. */
  readonly pathInput: 'frontend-path' | 'service-path';
  /** The reusable's default for `pathInput`, when it declares one. */
  readonly defaultPath?: string;
  readonly what: string;
}

const GATES: Readonly<Partial<Record<Component['type'], readonly Gate[]>>> = {
  frontend: [
    { reusable: 'gco-frontend-ci.yml', pathInput: 'frontend-path', defaultPath: 'frontend', what: 'CI' },
    {
      reusable: 'gco-frontend-deploy-production.yml',
      pathInput: 'frontend-path',
      defaultPath: 'frontend',
      what: 'production deploy',
    },
  ],
  worker: [
    { reusable: 'gco-workers-ci.yml', pathInput: 'service-path', what: 'CI' },
    { reusable: 'gco-workers-deploy.yml', pathInput: 'service-path', what: 'deploy' },
  ],
  mobile: [{ reusable: 'gco-mobile-ci.yml', pathInput: 'service-path', what: 'CI' }],
};

/** `<owner>/<repo>/.github/workflows/<file>@<ref>`: the reusable's file name. */
const REUSABLE_REF = /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/([\w.-]+)@\S+$/;

export interface Caller {
  /** The workflow file, relative to the project root. */
  readonly file: string;
  readonly reusable: string;
  readonly with: Readonly<Record<string, unknown>>;
}

/** Every job in a workflow's text that calls a reusable workflow, with what it passes. */
export function callersIn(file: string, text: string): Caller[] {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return [];
  }
  const jobs = (doc as { jobs?: unknown } | null)?.jobs;
  if (typeof jobs !== 'object' || jobs === null) return [];
  return Object.values(jobs).flatMap((job: unknown) => {
    const { uses, with: inputs } = (job ?? {}) as { uses?: unknown; with?: unknown };
    const reusable = typeof uses === 'string' ? REUSABLE_REF.exec(uses.trim())?.[1] : undefined;
    if (reusable === undefined) return [];
    const given = typeof inputs === 'object' && inputs !== null ? (inputs as Record<string, unknown>) : {};
    return [{ file, reusable, with: given }];
  });
}

/** `./frontend/web/` and `frontend/web` name one directory. */
const normalize = (dir: string): string => path.posix.join(dir.trim(), '.');

/**
 * Whether `caller` runs `gate` for the component at `componentPath`. A path given as an expression (`${{ inputs.… }}`,
 * a deploy chosen at dispatch) is chosen when the workflow runs, so it covers every component of the type.
 */
function covers(caller: Caller, gate: Gate, componentPath: string): boolean {
  if (caller.reusable !== gate.reusable) return false;
  const given = caller.with[gate.pathInput] ?? gate.defaultPath;
  if (typeof given !== 'string') return false;
  return given.includes('${{') || normalize(given) === normalize(componentPath);
}

/** `true` as YAML writes it, or the string a caller may quote. An expression is not proof the scan runs. */
const armed = (caller: Caller): boolean => caller.with[INPUT] === true || caller.with[INPUT] === 'true';

async function workflowCallers(projectRoot: string): Promise<Caller[]> {
  const dir = path.join(projectRoot, '.github', 'workflows');
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch {
    return [];
  }
  const callers: Caller[] = [];
  for (const name of names) {
    callers.push(...callersIn(`.github/workflows/${name}`, await readFile(path.join(dir, name), 'utf-8')));
  }
  return callers;
}

export async function pseudoWiring(projectRoot: string, components: Component[]): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const frontends = components.filter((component) => component.type === 'frontend');
  if (frontends.length > 0 && !existsSync(path.join(projectRoot, SWEEP_FILE))) {
    results.push({
      resource: 'project',
      file: SWEEP_FILE,
      message: `no pseudo-locale sweep: ${SWEEP_FILE} is missing, so no en-XA or ar-XB page of ${frontends
        .map((component) => component.path)
        .join(', ')} is swept`,
      action: `Restore ${SWEEP_FILE} from the create-gco-app template; the e2e workflow runs it`,
    });
  }
  const callers = await workflowCallers(projectRoot);
  for (const component of components) {
    for (const gate of GATES[component.type] ?? []) {
      const reaching = callers.filter((caller) => covers(caller, gate, component.path));
      if (reaching.some(armed)) continue;
      const unarmed = reaching[0];
      results.push({
        resource: component.path,
        file: unarmed?.file ?? '.github/workflows',
        message:
          unarmed === undefined
            ? `no workflow calls ${gate.reusable} for ${component.path} with ${INPUT}: true, so its ${gate.what} runs no pseudo-locale scan`
            : `${unarmed.file} calls ${gate.reusable} for ${component.path} without ${INPUT}: true, so its ${gate.what} runs no pseudo-locale scan`,
        action:
          unarmed === undefined
            ? `Call galanov-and-co/gco-devkit/.github/workflows/${gate.reusable}@v1 with \`${gate.pathInput}: ${component.path}\` and \`${INPUT}: true\``
            : `Pass \`${INPUT}: true\` to ${gate.reusable} in ${unarmed.file}`,
      });
    }
  }
  return results;
}
