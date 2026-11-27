import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';

import { carriesI18n } from '../manifest.js';
import type { Component } from '../manifest.js';
import type { RuleResult } from '../types.js';

/**
 * The pseudo-locale gates of a maxTier-shape product, wired or not (decisions.md PD-111 gap 1). Each gate is off
 * until the product turns it on, so a removed sweep or caller leaves every job green: this is what reports it.
 *
 * - The `en-XA` and `ar-XB` sweep of every website is one file at the product root, `e2e/i18n-sweep.e2e.test.ts`,
 *   which runs only where a workflow calls gco-devkit's `gco-e2e-ci.yml` on the `e2e` directory.
 * - The pseudo scan runs only where a workflow calls gco-devkit's reusable with `enable-pseudo-scan: true` for the
 *   component: a website's CI and production deploy, a Worker's CI and deploy, a mobile app's CI. A Worker without
 *   `"i18n": true` carries no catalog and is not asked for it.
 *
 * A caller is matched by the gco-devkit reusable it calls (at any ref) and the inputs it passes, never by its own file
 * name, which a product may change. A fork's copy of a reusable is not gco-devkit's, and a job whose `if` is the
 * literal `false` never runs, so neither counts.
 */
export const SWEEP_FILE = 'e2e/i18n-sweep.e2e.test.ts';

const INPUT = 'enable-pseudo-scan';

interface Gate {
  readonly reusable: string;
  /** The input naming the component's directory. */
  readonly pathInput: 'website-path' | 'service-path' | 'e2e-path';
  /** The reusable's default for `pathInput`, when it declares one. */
  readonly defaultPath?: string;
  readonly what: string;
  /**
   * A deploy whose target is chosen when it is dispatched: a path given as an expression covers every component of
   * the type. A CI caller runs on its own path, so an expression there covers none.
   */
  readonly dispatched?: boolean;
}

const GATES: Readonly<Partial<Record<Component['type'], readonly Gate[]>>> = {
  website: [
    { reusable: 'gco-website-ci.yml', pathInput: 'website-path', defaultPath: 'website', what: 'CI' },
    {
      reusable: 'gco-website-deploy-production.yml',
      pathInput: 'website-path',
      defaultPath: 'website',
      what: 'production deploy',
      dispatched: true,
    },
  ],
  worker: [
    { reusable: 'gco-workers-ci.yml', pathInput: 'service-path', what: 'CI' },
    { reusable: 'gco-workers-deploy.yml', pathInput: 'service-path', what: 'deploy', dispatched: true },
  ],
  mobile: [{ reusable: 'gco-mobile-ci.yml', pathInput: 'service-path', what: 'CI' }],
};

/** The sweep's runner: gco-devkit's e2e workflow, on the `e2e` directory the sweep sits in. */
const E2E_DIR = 'e2e';
const E2E: Gate = { reusable: 'gco-e2e-ci.yml', pathInput: 'e2e-path', defaultPath: E2E_DIR, what: 'e2e run' };

/** `galanov-and-co/gco-devkit/.github/workflows/<file>@<ref>`: the reusable's file name. */
const REUSABLE_REF = /^galanov-and-co\/gco-devkit\/\.github\/workflows\/([\w.-]+)@\S+$/;

/** A job `if` that can never be true. */
const NEVER = /^\s*(?:false|\$\{\{\s*false\s*\}\})\s*$/;

export interface Caller {
  /** The workflow file, relative to the project root. */
  readonly file: string;
  readonly reusable: string;
  readonly with: Readonly<Record<string, unknown>>;
}

/** Every job in a workflow's text that calls a gco-devkit reusable workflow, with what it passes; throws when the text does not parse. */
export function callersIn(file: string, text: string): Caller[] {
  // Warnings (an unresolved tag) would reach the doctor's stderr; only an error stops a workflow from running.
  const jobs = (parse(text, { logLevel: 'error' }) as { jobs?: unknown } | null)?.jobs;
  if (typeof jobs !== 'object' || jobs === null) return [];
  return Object.values(jobs).flatMap((job: unknown) => {
    const { uses, with: inputs, if: condition } = (job ?? {}) as { uses?: unknown; with?: unknown; if?: unknown };
    const reusable = typeof uses === 'string' ? REUSABLE_REF.exec(uses.trim())?.[1] : undefined;
    if (reusable === undefined || condition === false || (typeof condition === 'string' && NEVER.test(condition))) return [];
    const given = typeof inputs === 'object' && inputs !== null ? (inputs as Record<string, unknown>) : {};
    return [{ file, reusable, with: given }];
  });
}

/** `./website/web/` and `website/web` name one directory. */
const normalize = (dir: string): string => path.posix.join(dir.trim(), '.');

/** Whether `caller` runs `gate` for the directory `dir`. */
function covers(caller: Caller, gate: Gate, dir: string): boolean {
  if (caller.reusable !== gate.reusable) return false;
  const given = caller.with[gate.pathInput] ?? gate.defaultPath;
  if (typeof given !== 'string') return false;
  if (given.includes('${{')) return gate.dispatched === true;
  return normalize(given) === normalize(dir);
}

/** `true` as YAML writes it, or the string a caller may quote. An expression is not proof the scan runs. */
const armed = (caller: Caller): boolean => caller.with[INPUT] === true || caller.with[INPUT] === 'true';

/** The callers in the product's workflows, and a finding for each workflow that does not parse. */
async function workflowCallers(projectRoot: string): Promise<{ callers: Caller[]; unparsed: RuleResult[] }> {
  const dir = path.join(projectRoot, '.github', 'workflows');
  const callers: Caller[] = [];
  const unparsed: RuleResult[] = [];
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch {
    return { callers, unparsed };
  }
  for (const name of names) {
    const file = `.github/workflows/${name}`;
    let text: string;
    try {
      text = await readFile(path.join(dir, name), 'utf-8');
    } catch {
      // A directory or a broken link with a workflow's name is no workflow GitHub runs.
      continue;
    }
    try {
      callers.push(...callersIn(file, text));
    } catch (error) {
      unparsed.push({
        resource: 'project',
        file,
        message: `cannot parse ${file}: ${(error instanceof Error ? error.message : String(error)).split('\n')[0]}`,
        action: 'Correct the YAML; until every workflow parses, no caller is reported missing, since it may be the one',
      });
    }
  }
  return { callers, unparsed };
}

export async function pseudoWiring(projectRoot: string, components: Component[]): Promise<RuleResult[]> {
  const results: RuleResult[] = [];
  const websites = components.filter((component) => component.type === 'website');
  if (websites.length > 0 && !existsSync(path.join(projectRoot, SWEEP_FILE))) {
    results.push({
      resource: 'project',
      file: SWEEP_FILE,
      message: `no pseudo-locale sweep: ${SWEEP_FILE} is missing, so no en-XA or ar-XB page of ${websites
        .map((component) => component.path)
        .join(', ')} is swept`,
      action: `Restore ${SWEEP_FILE} from the create-gco-app template; the e2e workflow runs it`,
    });
  }
  const { callers, unparsed } = await workflowCallers(projectRoot);
  results.push(...unparsed);
  // A workflow that does not parse may hold the caller: asking for another would make a duplicate.
  const unread = unparsed.length > 0;
  if (websites.length > 0 && !unread && !callers.some((caller) => covers(caller, E2E, E2E_DIR))) {
    results.push({
      resource: 'project',
      file: '.github/workflows',
      message: `no workflow calls ${E2E.reusable} on ${E2E_DIR}, so ${SWEEP_FILE} never runs`,
      action: `Call galanov-and-co/gco-devkit/.github/workflows/${E2E.reusable}@v1 with \`${E2E.pathInput}: ${E2E_DIR}\``,
    });
  }
  for (const component of components.filter(carriesI18n)) {
    for (const gate of GATES[component.type] ?? []) {
      const reaching = callers.filter((caller) => covers(caller, gate, component.path));
      if (reaching.some(armed)) continue;
      const unarmed = reaching[0];
      if (unarmed === undefined && unread) continue;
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
