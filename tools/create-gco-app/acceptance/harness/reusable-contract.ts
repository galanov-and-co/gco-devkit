/**
 * GitHub's caller↔callee compile rules for reusable workflows, as pure
 * functions over parsed YAML, plus the on-disk resolution both sides need.
 *
 * A scaffolded thin-caller job (`jobs.<x>.uses: …/gco-<scope>-<action>.yml@v1`)
 * must satisfy rules GitHub only enforces at compile time, and that nothing
 * else in this repo checks: `unresolvedReusables` only asks whether a `uses:`
 * resolves to a file, and `actionlint` cannot read a private cross-repo `@v1`
 * reusable to validate its interface.
 *
 * WHY THIS IS A SHARED MODULE. These helpers were file-local to
 * `structure-reusable-workflow-contract.acceptance.test.ts`. Two files need them now:
 * that test (which validates every SCAFFOLD-emitted caller against its callee)
 * and `devkit-reusable-workflow-contract.unit.test.ts` (which validates devkit's
 * own reusables and exercises the pure rules against inlined fixtures). The
 * definitions moved rather than being copied — one interface parser, one
 * validator, one flat-ref regex.
 *
 * Leaf by construction: `node:fs`, `node:path`, `yaml` and `./workflows.js`.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isDevkitReusableWorkflow, resolveReusable } from './workflows.js';

// ─── Types ────────────────────────────────────────────────────────────────────

/** A reusable workflow's declared `on.workflow_call` contract. */
export interface WorkflowCallInterface {
  readonly inputs: Map<string, { required: boolean; hasDefault: boolean }>;
  /** `undefined` = the reusable declares no `secrets:` block at all. */
  readonly secrets?: Map<string, { required: boolean }>;
}

/** One scaffolded thin-caller job that `uses:` a devkit reusable. */
export interface ReusableCall {
  readonly callerFile: string;
  readonly jobKey: string;
  readonly ref: string;
  readonly withKeys: Set<string>;
  /** `'inherit'` = `secrets: inherit`; a Set = explicit map; `undefined` = none. */
  readonly secrets: 'inherit' | Set<string> | undefined;
}

// ─── Pure helpers ───────────────────────────────────────────────────────────────

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

export function refFilename(ref: string): string {
  return ref.split('@')[0]?.split('/').pop() ?? ref;
}

/**
 * A devkit reusable `uses:` is FLAT iff exactly one segment (the `.yml`/`.yaml`
 * filename) sits between `.github/workflows/` and the `@ref`.
 */
export const FLAT_DEVKIT_REUSABLE_RE =
  /^galanov-and-co\/gco-devkit\/\.github\/workflows\/[^/]+\.ya?ml@/;

export function isFlatDevkitReusableRef(raw: string): boolean {
  return FLAT_DEVKIT_REUSABLE_RE.test(raw);
}

/** Parse a reusable workflow doc's `on.workflow_call` inputs + secrets. */
export function extractInterface(doc: unknown): WorkflowCallInterface {
  const on = asRecord(asRecord(doc)?.['on']);
  const wc = asRecord(on?.['workflow_call']);
  const inputs = new Map<string, { required: boolean; hasDefault: boolean }>();
  const rawInputs = asRecord(wc?.['inputs']);
  if (rawInputs) {
    for (const [name, spec] of Object.entries(rawInputs)) {
      const s = asRecord(spec);
      inputs.set(name, {
        required: s?.['required'] === true,
        hasDefault: s?.['default'] !== undefined,
      });
    }
  }
  let secrets: Map<string, { required: boolean }> | undefined;
  if (wc && 'secrets' in wc) {
    secrets = new Map<string, { required: boolean }>();
    const rawSecrets = asRecord(wc['secrets']);
    if (rawSecrets) {
      for (const [name, spec] of Object.entries(rawSecrets)) {
        secrets.set(name, { required: asRecord(spec)?.['required'] === true });
      }
    }
  }
  return { inputs, secrets };
}

/** GitHub's caller↔callee compile rules, as a list of human-readable problems. */
export function validateInterface(
  call: ReusableCall,
  iface: WorkflowCallInterface,
): string[] {
  const problems: string[] = [];
  // 2a. no undeclared input.
  for (const key of call.withKeys) {
    if (!iface.inputs.has(key)) problems.push(`undeclared input '${key}'`);
  }
  // 2b. every required input without a default is provided.
  for (const [name, spec] of iface.inputs) {
    if (spec.required && !spec.hasDefault && !call.withKeys.has(name)) {
      problems.push(`missing required input '${name}'`);
    }
  }
  // 3. explicit secrets (skip `inherit` — cannot be checked statically).
  if (call.secrets && call.secrets !== 'inherit') {
    if (iface.secrets === undefined) {
      for (const key of call.secrets) {
        problems.push(`maps secret '${key}' but reusable declares no secrets`);
      }
    } else {
      for (const key of call.secrets) {
        if (!iface.secrets.has(key)) problems.push(`undeclared secret '${key}'`);
      }
      for (const [name, spec] of iface.secrets) {
        if (spec.required && !call.secrets.has(name)) {
          problems.push(`missing required secret '${name}'`);
        }
      }
    }
  }
  return problems;
}

/** Collect every devkit-reusable caller job from a scaffold's workflows. */
export async function reusableCalls(projectDir: string): Promise<ReusableCall[]> {
  const wfDir = path.join(projectDir, '.github', 'workflows');
  let files: string[];
  try {
    files = (await readdir(wfDir)).filter(
      (f) => f.endsWith('.yml') || f.endsWith('.yaml'),
    );
  } catch {
    return [];
  }
  const calls: ReusableCall[] = [];
  for (const file of files.sort()) {
    const doc: unknown = parseYaml(await readFile(path.join(wfDir, file), 'utf-8'));
    const jobs = asRecord(asRecord(doc)?.['jobs']);
    if (!jobs) continue;
    for (const [jobKey, rawJob] of Object.entries(jobs)) {
      const job = asRecord(rawJob);
      const ref = typeof job?.['uses'] === 'string' ? job['uses'] : undefined;
      if (!ref || !isDevkitReusableWorkflow(ref)) continue;
      const withRec = asRecord(job?.['with']);
      const rawSecrets = job?.['secrets'];
      const secrets =
        rawSecrets === 'inherit'
          ? 'inherit'
          : asRecord(rawSecrets)
            ? new Set(Object.keys(asRecord(rawSecrets)!))
            : undefined;
      calls.push({
        callerFile: file,
        jobKey,
        ref,
        withKeys: new Set(withRec ? Object.keys(withRec) : []),
        secrets,
      });
    }
  }
  return calls;
}

// ─── Interface cache ────────────────────────────────────────────────────────────

const interfaceCache = new Map<string, WorkflowCallInterface | undefined>();

/** Resolve a reusable ref to its on-disk declared interface (cached). */
export async function interfaceFor(
  ref: string,
): Promise<WorkflowCallInterface | undefined> {
  const file = resolveReusable(ref);
  if (!file) return undefined;
  if (interfaceCache.has(file)) return interfaceCache.get(file);
  let iface: WorkflowCallInterface | undefined;
  try {
    iface = extractInterface(parseYaml(await readFile(file, 'utf-8')));
  } catch {
    // Unresolved on disk — existence is `structure-ci-command-mapping`'s concern.
    iface = undefined;
  }
  interfaceCache.set(file, iface);
  return iface;
}