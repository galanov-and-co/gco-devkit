/**
 * The job-classification contract (plan steps 5.10 / 5.10a).
 *
 * DA-3 puts every job in exactly one of five classes, and only the PORTABLE class
 * may consume a `runs-on` input. A classification only a human applies is not a
 * control, so these are the pure rules a gate asserts:
 *
 *  1. Every job in a `gco-*` reusable either CONSUMES the `runs-on` input or
 *     carries a LITERAL plus a `# runner-class:` comment naming its class.
 *  2. A job whose built-in token carries a DE-13 write scope may not consume the
 *     input — that is the credential-bearing class, and it takes a literal.
 *  3. Every `gco-*` reusable declares an explicit `permissions:` block.
 *     `default_workflow_permissions` is `write` organisation-wide, so an absent
 *     block is not a neutral omission (`core/rules/devops/cicd.md` §7).
 *  4. Caller side: a caller that PASSES the input must not use `secrets: inherit`
 *     and must map every secret its reusable declares.
 *
 * WHY THE COMMENT IS PARSED FROM RAW TEXT. A YAML parser drops comments, and the
 * class is carried by a comment on purpose — it has to be legible at the line the
 * reader is looking at, not in a table two files away. So rule 1 reads the raw
 * lines and rules 2-4 read the parsed document; each function takes what it needs.
 *
 * WHY THESE ARE PURE FUNCTIONS. `core/rules/devops/security-scanning.md` §1: a
 * gate is trusted only after it has been observed FAILING. Every rule here is
 * exercised in both directions against inlined fixtures in the test beside it, so
 * the negative direction does not depend on the state of the repository.
 */

import { asRecord } from './reusable-contract.js';

/**
 * The four scopes that make a built-in token credential-bearing (DE-13).
 *
 * `pull-requests: write` is deliberately absent, and the exclusion is
 * load-bearing rather than an oversight: `gco-secret-scan` carries
 * `contents: read` + `pull-requests: write` and nothing else, and the plan's own
 * acceptance test requires it to run ON the fleet. Its worst case is authored by
 * the repository and is visible and reversible — a comment, a label, a review —
 * and it executes nothing later, which is what separates it from these four.
 * TRIGGER: if `required_approving_review_count` ever rises above 0 at the
 * organisation or in any repository ruleset, an approval starts gating merges and
 * `pull-requests` belongs in this list.
 */
export const DE13_WRITE_SCOPES = [
  'packages',
  'contents',
  'actions',
  'security-events',
] as const;

/** The five classes of DA-3. */
export const RUNNER_CLASSES = [
  'portable',
  'architecture-bound',
  'slot-expensive',
  'calibrated',
  'credential-bearing',
] as const;

export type RunnerClass = (typeof RUNNER_CLASSES)[number];

export interface JobRouting {
  jobKey: string;
  /** The raw `runs-on:` value, trimmed. */
  runsOn: string;
  /** The class named by the nearest preceding `# runner-class:` comment, if any. */
  declaredClass: string | undefined;
  /** True when `runs-on` interpolates the workflow's own `inputs.runs-on`. */
  consumesInput: boolean;
}

const JOB_KEY_RE = /^ {2}([A-Za-z0-9_-]+):\s*$/;
const RUNS_ON_RE = /^ {4}runs-on:\s*(.+?)\s*$/;
const CLASS_COMMENT_RE = /^\s*#\s*runner-class:\s*(.+?)\s*$/;

/**
 * Read every job's routing out of a workflow's RAW text.
 *
 * The class comment is the nearest `# runner-class:` line above the `runs-on:`
 * key within the same job — "nearest above" rather than "anywhere in the job" so
 * that a comment left behind by a deleted job cannot vouch for a later one.
 */
export function jobRoutings(text: string): JobRouting[] {
  const lines = text.split('\n');
  const out: JobRouting[] = [];
  let inJobs = false;
  let jobKey: string | undefined;
  let pendingClass: string | undefined;

  for (const line of lines) {
    if (line === 'jobs:') {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;

    const jm = JOB_KEY_RE.exec(line);
    if (jm) {
      jobKey = jm[1];
      pendingClass = undefined;
      continue;
    }

    const cm = CLASS_COMMENT_RE.exec(line);
    if (cm) {
      pendingClass = cm[1];
      continue;
    }

    const rm = RUNS_ON_RE.exec(line);
    if (rm && jobKey) {
      const runsOn = rm[1]!;
      out.push({
        jobKey,
        runsOn,
        declaredClass: pendingClass,
        consumesInput: /\binputs\.runs-on\b/.test(runsOn),
      });
      pendingClass = undefined;
    }
  }
  return out;
}

/** The bare class name, stripped of any parenthesised credential kind. */
export function classNameOf(declared: string | undefined): string | undefined {
  if (!declared) return undefined;
  return declared.replace(/\s*\(.*$/, '').trim();
}

/**
 * Step 5.6b: a credential-bearing literal must say WHICH KIND of credential pins
 * it, because the two have different revocation stories — a write-capable
 * organisation secret is rotated by hand and is unbounded until somebody does,
 * while a write-scoped built-in token expires by itself.
 */
export function credentialKindDeclared(declared: string): boolean {
  return /\bsecret\b/.test(declared) || /\btoken\b/.test(declared);
}

/** Rule 1 + the 5.6b refinement, for one job. Returns problems, [] when clean. */
export function validateJobRouting(r: JobRouting): string[] {
  const problems: string[] = [];
  if (r.consumesInput) {
    if (!/\|\|\s*'ubuntu-latest'/.test(r.runsOn)) {
      problems.push(
        `${r.jobKey}: consumes inputs.runs-on without an explicit ` +
          `|| 'ubuntu-latest' coalesce — an EMPTY caller value SUPPRESSES the input ` +
          `default rather than falling back to it, so clearing GCO_RUNNER would make ` +
          `this job unschedulable and queue it for 24 hours instead of rolling it back`,
      );
    }
    return problems;
  }

  const name = classNameOf(r.declaredClass);
  if (!name) {
    problems.push(
      `${r.jobKey}: carries a literal runs-on with no '# runner-class:' comment — ` +
        `every job belongs to exactly one of DA-3's five classes, and a reader must ` +
        `be able to tell which without re-deriving it`,
    );
    return problems;
  }
  if (!(RUNNER_CLASSES as readonly string[]).includes(name)) {
    problems.push(
      `${r.jobKey}: unknown runner class '${name}' — expected one of ${RUNNER_CLASSES.join(', ')}`,
    );
    return problems;
  }
  if (name === 'portable') {
    problems.push(
      `${r.jobKey}: declared 'portable' but carries a literal — the portable class ` +
        `is the only one that consumes the runs-on input`,
    );
  }
  if (name === 'credential-bearing' && !credentialKindDeclared(r.declaredClass!)) {
    problems.push(
      `${r.jobKey}: credential-bearing literal does not name WHICH KIND of credential ` +
        `pins it (5.6b) — a write-capable organisation secret is hand-rotated and ` +
        `unbounded, a write-scoped built-in token expires by itself`,
    );
  }
  return problems;
}

/** Every DE-13 write scope granted by a `permissions:` map. */
export function de13WriteScopes(perms: unknown): string[] {
  const map = asRecord(perms);
  if (!map) return [];
  return DE13_WRITE_SCOPES.filter((s) => map[s] === 'write');
}

/**
 * Rule 2. A job whose token carries a DE-13 write scope is credential-bearing and
 * must not be routable by a caller. Returns problems, [] when clean.
 */
export function validateTokenReach(
  jobKey: string,
  consumesInput: boolean,
  effectivePerms: unknown,
): string[] {
  const scopes = de13WriteScopes(effectivePerms);
  if (consumesInput && scopes.length > 0) {
    return [
      `${jobKey}: consumes the runs-on input while its built-in token carries ` +
        `${scopes.map((s) => `${s}: write`).join(', ')} — DE-13 makes that job ` +
        `credential-bearing, and a credential-bearing job takes a literal. Either ` +
        `pin it, or remove the scope if it is vestigial (as 5.4c did for the scans)`,
    ];
  }
  return [];
}

export interface CallerCall {
  callerFile: string;
  jobKey: string;
  /** Does this call pass the `runs-on` input? */
  passesRunsOn: boolean;
  /** `'inherit'`, the set of explicitly mapped names, or undefined for no block. */
  secrets: 'inherit' | Set<string> | undefined;
  /** Secret names the called reusable declares. */
  declaredSecrets: string[];
}

/**
 * Rule 4 (step 5.10a). Opting a job onto the fleet and bounding its secret
 * exposure must be ONE change that cannot be made separately.
 *
 * This cannot be left to discipline. `secrets: inherit` is observed to deliver
 * UNDECLARED organisation secrets to a called workflow (run 30643843329, against
 * a negative control), so classification by `runs-on` bounds delivery not at all
 * — the caller's `secrets:` line does. And `PACKAGES_READ_TOKEN` is
 * `required: false`, so a forgotten mapping does not fail the job: it degrades
 * silently to a weaker token with a warning.
 */
export function validateCallerOptIn(call: CallerCall): string[] {
  if (!call.passesRunsOn) return [];
  const where = `${call.callerFile}#${call.jobKey}`;
  if (call.secrets === 'inherit') {
    return [
      `${where}: passes the runs-on input AND uses 'secrets: inherit' — inherit ` +
        `delivers UNDECLARED organisation secrets to the called workflow, so a job ` +
        `that may run on a self-hosted runner must map each consumed secret by name`,
    ];
  }
  const mapped = call.secrets ?? new Set<string>();
  const missing = call.declaredSecrets.filter((s) => !mapped.has(s));
  if (missing.length > 0) {
    return [
      `${where}: passes the runs-on input but does not map ${missing.join(', ')} — ` +
        `the reusable declares them, and PACKAGES_READ_TOKEN is required: false, so a ` +
        `forgotten mapping degrades silently to a weaker token instead of failing`,
    ];
  }
  return [];
}
