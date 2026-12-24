/**
 * The reusable-owned runner-routing contract.
 *
 * Reusable jobs no longer accept a caller-selected runner. Each routable job
 * owns the single organization-variable fleet route; deliberately excluded
 * jobs keep a literal hosted label, `ubuntu-latest` or `ubuntu-slim`. The fleet
 * is ARM64, so the fleet route falls back to the hosted ARM64 label when the
 * variable is unset.
 *
 * These helpers are pure so the owning unit test can prove every rejection in
 * both directions without mutating a real workflow.
 */

import { asRecord } from "./reusable-contract.js";

export const RUNNER_ROUTE_EXPRESSIONS = {
  FLEET: "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}",
  HOSTED: "ubuntu-latest",
} as const;

export type RunnerRoute = keyof typeof RUNNER_ROUTE_EXPRESSIONS;

/**
 * The hosted route's second literal: GitHub's 1-vCPU container runner, a third of
 * `ubuntu-latest`'s per-minute rate. It has no Docker daemon and ends any job at 15 minutes, so it
 * carries only short hosted jobs that run no container (`devkit/rules/reusable-workflows.md` §10).
 * Hosted all the same: a job on it never reaches the self-hosted fleet.
 */
export const HOSTED_SLIM_LABEL = "ubuntu-slim";

/** The slim runner's own job cap, in minutes: a longer job is killed whatever it declares. */
export const HOSTED_SLIM_MAX_MINUTES = 15;

/** The one organization variable a fleet route may read. */
const FLEET_ROUTE_VARIABLE = "GCO_RUNNER";

export interface JobRouting {
  workflowFile: string;
  jobKey: string;
  jobName: string;
  runsOn: string;
  route: RunnerRoute | undefined;
}

/**
 * The five built-in-token scopes that require a hosted runner.
 *
 * `issues` joined the set with the adoptable-SDK notifier
 * (`gco-mobile-expo-adoptable.yml`), which consumes no organisation secret at all — its
 * only credential is a built-in token carrying `issues: write`. That token expires with
 * the job, but while it lives it can open, edit and close issues in the calling
 * repository, which is exactly the reach the hosted-runner rule keeps off the self-hosted fleet.
 *
 * `portfolio/rules/devops/cicd.md` §7 and `devkit/rules/reusable-workflows.md` §10 carry
 * the same list in prose. All three must move together: §10 cross-references the
 * portfolio rule, so amending one leaves the two rules openly disagreeing.
 *
 * NOTE `actions` here is `actions: write`. `actions: read` — which the notifier also
 * declares, for its skipped-run detection — is not a write scope and does not route a
 * job hosted.
 */
export const DE13_WRITE_SCOPES = [
  "packages",
  "contents",
  "actions",
  "security-events",
  "issues",
] as const;

function isRunnerSelectionKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return normalized === "runs-on" || normalized.includes("runner");
}

export function routeForRunsOn(runsOn: string): RunnerRoute | undefined {
  for (const [route, expression] of Object.entries(RUNNER_ROUTE_EXPRESSIONS)) {
    if (runsOn === expression) return route as RunnerRoute;
  }
  if (runsOn === HOSTED_SLIM_LABEL) return "HOSTED";
  return undefined;
}

export interface JobRoutingScan {
  routings: JobRouting[];
  /** Jobs whose `runs-on` exists but is unroutable — never silently skipped. */
  problems: string[];
}

/** Name the YAML kind of a present-but-non-scalar `runs-on`, for the message. */
function runsOnKind(value: unknown): string {
  if (Array.isArray(value)) return "a sequence";
  if (asRecord(value)) return "a mapping";
  return `a ${typeof value}`;
}

/**
 * Read direct jobs only; reusable-caller jobs have `uses:` and no `runs-on`.
 *
 * ABSENT `runs-on` is the caller-job shape and is skipped. A `runs-on` that is
 * PRESENT but not a scalar string — the legal YAML sequence form
 * (`runs-on: [self-hosted, gco-ci-light]`) or mapping form
 * (`runs-on: {group:, labels:}`) — is REFUSED, never classified.
 *
 * Refusal rather than classification is deliberate. `devkit/rules/reusable-workflows.md` §10
 * defines exactly two routes, and both are scalar strings: the exact
 * `${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}` expression and a literal hosted
 * label (`ubuntu-latest` or `ubuntu-slim`). A label sequence or a runner-group mapping hard-pins the job to
 * specific runners, bypassing both the `vars.*` indirection that makes the route
 * reversible and the explicit hosted fallback the rule mandates — so it
 * is outside the contract by construction, and classifying it would require inventing
 * a third route the rule does not define. Skipping it silently was the real defect: an
 * unclassified job entered neither the fleet map nor the hosted set, so the map-equality,
 * hosted-set-equality and token-reach `validateTokenReach` legs all stayed green over a job
 * pinned to the fleet outside the contract.
 */
export function jobRoutings(workflowFile: string, doc: unknown): JobRoutingScan {
  const jobs = asRecord(asRecord(doc)?.["jobs"]) ?? {};
  const routings: JobRouting[] = [];
  const problems: string[] = [];

  for (const [jobKey, rawJob] of Object.entries(jobs)) {
    const job = asRecord(rawJob);
    if (!job || !("runs-on" in job)) continue;
    const runsOn = job["runs-on"];
    if (runsOn === undefined || runsOn === null) continue;
    if (typeof runsOn !== "string") {
      problems.push(
        `${workflowFile}#${jobKey}: runs-on is ${runsOnKind(runsOn)}, not one of the two ` +
          `scalar routes; a non-scalar runs-on is outside the runner-route contract and ` +
          `cannot be classified`,
      );
      continue;
    }
    const rawName = job["name"];
    routings.push({
      workflowFile,
      jobKey,
      jobName: typeof rawName === "string" ? rawName : jobKey,
      runsOn,
      route: routeForRunsOn(runsOn),
    });
  }
  return { routings, problems };
}

/** Reject legacy/unknown route variables, caller inputs, malformed fallbacks and wrong routes. */
export function validateJobRouting(
  routing: JobRouting,
  expectedRoute?: RunnerRoute,
): string[] {
  const where = `${routing.workflowFile}#${routing.jobKey}`;
  const problems: string[] = [];

  if (/\binputs\.[A-Za-z0-9_-]*runner|\binputs\.runs-on/.test(routing.runsOn)) {
    problems.push(
      `${where}: runner selection is caller-owned through an inputs.* expression`,
    );
  }

  const variables = [
    ...routing.runsOn.matchAll(/\bvars\.([A-Za-z0-9_]+)/g),
  ].map((m) => m[1]);
  for (const variable of variables) {
    if (variable !== FLEET_ROUTE_VARIABLE) {
      problems.push(
        `${where}: uses legacy or unknown route variable ${variable}`,
      );
    }
  }

  if (!routing.route) {
    problems.push(
      `${where}: runs-on must be the exact ${RUNNER_ROUTE_EXPRESSIONS.FLEET} ` +
        `expression, or literal ubuntu-latest or ${HOSTED_SLIM_LABEL}`,
    );
  } else if (expectedRoute && routing.route !== expectedRoute) {
    problems.push(
      `${where}: expected ${expectedRoute}, observed ${routing.route}`,
    );
  }
  return [...new Set(problems)];
}

/** Every `gco-*` reusable must expose no runner-selection input at all. */
export function reusableRunnerInputProblems(
  workflowFile: string,
  doc: unknown,
): string[] {
  const root = asRecord(doc);
  const workflowCall = asRecord(asRecord(root?.["on"])?.["workflow_call"]);
  const inputs = asRecord(workflowCall?.["inputs"]) ?? {};
  return Object.keys(inputs)
    .filter(isRunnerSelectionKey)
    .map(
      (key) =>
        `${workflowFile}: workflow_call declares forbidden runner-selection input '${key}'`,
    );
}

export interface CallerRunnerArgumentAudit {
  callsSeen: number;
  problems: string[];
}

/** Reject runner-selection arguments on every job that calls a reusable workflow. */
export function callerRunnerArgumentProblems(
  workflowFile: string,
  doc: unknown,
): CallerRunnerArgumentAudit {
  const jobs = asRecord(asRecord(doc)?.["jobs"]) ?? {};
  const problems: string[] = [];
  let callsSeen = 0;

  for (const [jobKey, rawJob] of Object.entries(jobs)) {
    const job = asRecord(rawJob);
    if (typeof job?.["uses"] !== "string") continue;
    callsSeen += 1;
    const withRecord = asRecord(job?.["with"]) ?? {};
    for (const key of Object.keys(withRecord).filter(isRunnerSelectionKey)) {
      problems.push(
        `${workflowFile}#${jobKey}: passes forbidden runner-selection argument '${key}'`,
      );
    }
  }
  return { callsSeen, problems };
}

/**
 * Raw-text counterpart for Eta workflow templates, whose control-flow lines are
 * intentionally not valid YAML until rendered. It recognizes only the stable
 * thin-caller shape (`jobs.<job>.uses` plus sibling `with:`), so interpolation
 * inside unrelated values cannot create a false call.
 */
export function callerRunnerArgumentProblemsFromText(
  workflowFile: string,
  text: string,
): CallerRunnerArgumentAudit {
  let jobKey: string | undefined;
  let reusableCall = false;
  let inWith = false;
  let callsSeen = 0;
  const problems: string[] = [];

  for (const line of text.split("\n")) {
    const jobMatch = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (jobMatch) {
      jobKey = jobMatch[1];
      reusableCall = false;
      inWith = false;
      continue;
    }
    if (!jobKey) continue;
    if (/^ {4}uses:\s*\S/.test(line)) {
      reusableCall = true;
      callsSeen += 1;
      continue;
    }
    if (/^ {4}with:\s*$/.test(line)) {
      inWith = reusableCall;
      continue;
    }
    if (/^ {4}\S/.test(line)) inWith = false;
    if (!inWith) continue;
    const inputMatch = /^ {6}([A-Za-z0-9_-]+):/.exec(line);
    const key = inputMatch?.[1];
    if (key && isRunnerSelectionKey(key)) {
      problems.push(
        `${workflowFile}#${jobKey}: passes forbidden runner-selection argument '${key}'`,
      );
    }
  }
  return { callsSeen, problems };
}

/** Every hosted-only write scope granted by a permissions map. */
export function de13WriteScopes(perms: unknown): string[] {
  const map = asRecord(perms);
  if (!map) return [];
  return DE13_WRITE_SCOPES.filter((scope) => map[scope] === "write");
}

/** A fleet-routable job may not carry a write-scoped built-in token. */
export function validateTokenReach(
  jobKey: string,
  route: RunnerRoute | undefined,
  effectivePerms: unknown,
): string[] {
  const scopes = de13WriteScopes(effectivePerms);
  if (route && route !== "HOSTED" && scopes.length > 0) {
    return [
      `${jobKey}: route ${route} may reach a self-hosted runner while its built-in token carries ` +
        `${scopes.map((scope) => `${scope}: write`).join(", ")}`,
    ];
  }
  return [];
}
