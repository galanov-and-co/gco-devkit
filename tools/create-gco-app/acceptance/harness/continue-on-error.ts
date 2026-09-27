/**
 * The `continue-on-error` contract for devkit's own `.github` tree
 * (devkit/rules/reusable-workflows.md §14).
 *
 * Every job and step of every workflow under `.github/workflows/`, and every step of
 * every composite action under `.github/actions/**`, is a location. A location
 * DECLARES `continue-on-error` when the key is present, whatever its value: `false`
 * today is an expression tomorrow, and the owning test compares the declared set to
 * a fixed list.
 *
 * Leaf module: node built-ins, `reusable-contract.js` and `yaml` only, so the owning
 * unit test never pulls in the harness barrel.
 */

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';

import { asRecord } from './reusable-contract.js';

export interface ContinueOnErrorScan {
  /** Every location the scan judged, in document order. */
  locations: string[];
  /** The locations that carry the key, in document order. */
  declared: string[];
  /** Shapes the scan could not judge; each one is a failure. */
  problems: string[];
}

const KEY = 'continue-on-error';

/** Every `runs.using` the runner accepts, lower-cased: it compares them ignoring case. */
const KNOWN_USING = new Set(['composite', 'docker', 'node12', 'node16', 'node20', 'node24']);

/**
 * Every file under `dir` (absolute), relative to `root`, skipping `node_modules`
 * directories. Anything that is neither a regular file nor a directory, a symbolic
 * link included, throws naming its path: the scan does not follow links, and a
 * skipped entry would be an unscanned one.
 */
async function walk(root: string, dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') files.push(...(await walk(root, full)));
    } else if (entry.isFile()) {
      files.push(rel);
    } else {
      throw new Error(`${rel}: not a regular file or directory`);
    }
  }
  return files;
}

/** `*.yml` / `*.yaml` directly in `.github/workflows/`, repo-relative, sorted. */
export async function workflowFiles(root: string): Promise<string[]> {
  const dir = path.join(root, '.github', 'workflows');
  return (await walk(root, dir))
    .filter((file) => path.posix.dirname(file) === '.github/workflows' && /\.ya?ml$/.test(file))
    .sort();
}

/** `action.yml` / `action.yaml` at any depth under `.github/actions/`, repo-relative, sorted. */
export async function compositeActionFiles(root: string): Promise<string[]> {
  return (await walk(root, path.join(root, '.github', 'actions')))
    .filter((file) => /^action\.ya?ml$/.test(path.posix.basename(file)))
    .sort();
}

/** Every file at any depth under the scaffolder's `templates/.github/`, repo-relative, sorted. */
export async function templateWorkflowFiles(root: string): Promise<string[]> {
  return (await walk(root, path.join(root, 'tools', 'create-gco-app', 'templates', '.github'))).sort();
}

/** Parse one workflow or action, resolving `<<` merge keys as GitHub does. */
export function parseYamlDocument(text: string): unknown {
  return parse(text, { merge: true });
}

/** A step's location key: its `id`, else its `name`, else `[<index>]`. */
function stepKey(step: Record<string, unknown>, index: number): string {
  for (const field of ['id', 'name']) {
    const value = step[field];
    if (typeof value === 'string' && value !== '') return value;
  }
  return `[${index}]`;
}

/** The steps of one job or one composite action; a repeated location is a problem. */
function scanSteps(prefix: string, steps: unknown[], out: ContinueOnErrorScan): void {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  steps.forEach((raw, index) => {
    const step = asRecord(raw) ?? {};
    const location = `${prefix}#${stepKey(step, index)}`;
    out.locations.push(location);
    if (KEY in step) out.declared.push(location);
    if (seen.has(location) && !repeated.has(location)) {
      repeated.add(location);
      out.problems.push(`${location}: more than one step has this location`);
    }
    seen.add(location);
  });
}

/** Scan one parsed workflow (`kind: 'workflow'`) or action (`kind: 'action'`). */
export function continueOnErrorScan(
  relPath: string,
  kind: 'workflow' | 'action',
  doc: unknown,
): ContinueOnErrorScan {
  const out: ContinueOnErrorScan = { locations: [], declared: [], problems: [] };
  if (kind === 'workflow') {
    const jobs = asRecord(asRecord(doc)?.['jobs']);
    if (jobs === undefined) {
      out.problems.push(`${relPath}: no jobs mapping`);
      return out;
    }
    for (const [name, raw] of Object.entries(jobs)) {
      const job = asRecord(raw) ?? {};
      const location = `${relPath}#${name}`;
      out.locations.push(location);
      if (KEY in job) out.declared.push(location);
      const steps = job['steps'];
      if (Array.isArray(steps)) scanSteps(location, steps, out);
    }
    return out;
  }
  const runs = asRecord(asRecord(doc)?.['runs']);
  const raw = runs?.['using'];
  const using = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (runs === undefined || !KNOWN_USING.has(using)) {
    out.problems.push(`${relPath}: unknown runs.using`);
    return out;
  }
  if (using !== 'composite') return out;
  const steps = runs['steps'];
  if (!Array.isArray(steps) || steps.length === 0) {
    out.problems.push(`${relPath}: composite action with no steps`);
    return out;
  }
  scanSteps(relPath, steps, out);
  return out;
}
