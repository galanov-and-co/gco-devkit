/**
 * The reusable-owned runner-routing contract (DA-12, plan steps 6.3-6.5).
 *
 * Reusable jobs no longer accept a caller-selected runner. Each routable job
 * owns exactly one of three independently reversible organization-variable
 * routes; deliberately excluded jobs keep literal `ubuntu-latest`.
 *
 * These helpers are pure so the owning unit test can prove every rejection in
 * both directions without mutating a real workflow.
 */

import { asRecord } from "./reusable-contract.js";

export const RUNNER_ROUTE_EXPRESSIONS = {
  LIGHT: "${{ vars.GCO_RUNNER_LIGHT || 'ubuntu-latest' }}",
  GENERAL: "${{ vars.GCO_RUNNER_GENERAL || 'ubuntu-latest' }}",
  MEDIUM: "${{ vars.GCO_RUNNER_MEDIUM || 'ubuntu-latest' }}",
  HOSTED: "ubuntu-latest",
} as const;

export type RunnerRoute = keyof typeof RUNNER_ROUTE_EXPRESSIONS;

export interface JobRouting {
  workflowFile: string;
  jobKey: string;
  jobName: string;
  runsOn: string;
  route: RunnerRoute | undefined;
}

/** The four built-in-token scopes that require a hosted runner (DE-13). */
export const DE13_WRITE_SCOPES = [
  "packages",
  "contents",
  "actions",
  "security-events",
] as const;

function isRunnerSelectionKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return normalized === "runs-on" || normalized.includes("runner");
}

export function routeForRunsOn(runsOn: string): RunnerRoute | undefined {
  for (const [route, expression] of Object.entries(RUNNER_ROUTE_EXPRESSIONS)) {
    if (runsOn === expression) return route as RunnerRoute;
  }
  return undefined;
}

/** Read direct jobs only; reusable-caller jobs have `uses:` and no `runs-on`. */
export function jobRoutings(workflowFile: string, doc: unknown): JobRouting[] {
  const jobs = asRecord(asRecord(doc)?.["jobs"]) ?? {};
  const out: JobRouting[] = [];

  for (const [jobKey, rawJob] of Object.entries(jobs)) {
    const job = asRecord(rawJob);
    const runsOn = job?.["runs-on"];
    if (typeof runsOn !== "string") continue;
    const rawName = job?.["name"];
    out.push({
      workflowFile,
      jobKey,
      jobName: typeof rawName === "string" ? rawName : jobKey,
      runsOn,
      route: routeForRunsOn(runsOn),
    });
  }
  return out;
}

/** Reject legacy/unknown route variables, caller inputs, malformed fallbacks and wrong tiers. */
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
    if (
      !["GCO_RUNNER_LIGHT", "GCO_RUNNER_GENERAL", "GCO_RUNNER_MEDIUM"].includes(
        variable!,
      )
    ) {
      problems.push(
        `${where}: uses legacy or unknown route variable ${variable}`,
      );
    }
  }

  if (!routing.route) {
    problems.push(
      `${where}: runs-on must be one exact GCO_RUNNER_LIGHT/GENERAL/MEDIUM expression ` +
        `with an ubuntu-latest fallback, or literal ubuntu-latest`,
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

/** Every DE-13 write scope granted by a permissions map. */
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
