/**
 * The job-budget contract for `gco-*` reusables (devkit/rules/reusable-workflows.md §13).
 *
 * Every direct job — every job without `uses:` — declares `timeout-minutes` as a
 * positive integer literal. A job with none inherits GitHub's 360-minute default,
 * which holds a runner slot for six hours when the job wedges. A `uses:` job is
 * exempt: GitHub admits no `timeout-minutes` on a reusable-workflow call.
 *
 * Leaf module: node built-ins and `reusable-contract.js` only, so the owning unit
 * test never pulls in the harness barrel.
 */

import { readdir } from "node:fs/promises";

import { asRecord } from "./reusable-contract.js";

export interface DirectJob {
  /** `<file>#<job>`. */
  id: string;
  body: Record<string, unknown>;
}

/**
 * The one `gco-*` file list the timeout contract reads. Every test that judges or
 * counts the scanned set takes it from here, so narrowing the filter narrows all of
 * them together.
 */
export async function reusableWorkflowFiles(
  workflowsDir: string,
): Promise<string[]> {
  return (await readdir(workflowsDir))
    .filter((file) => file.startsWith("gco-") && file.endsWith(".yml"))
    .sort();
}

/** Every direct job in one parsed workflow, in document order. */
export function directJobs(file: string, doc: unknown): DirectJob[] {
  const jobs = asRecord(asRecord(doc)?.["jobs"]);
  if (jobs === undefined) return [];
  const direct: DirectJob[] = [];
  for (const [key, value] of Object.entries(jobs)) {
    const body = asRecord(value) ?? {};
    if (body["uses"] !== undefined) continue;
    direct.push({ id: `${file}#${key}`, body });
  }
  return direct;
}

/** One problem string per direct job without a positive-integer budget. */
export function jobTimeoutProblems(file: string, doc: unknown): string[] {
  if (asRecord(asRecord(doc)?.["jobs"]) === undefined) {
    return [`${file}: no jobs mapping`];
  }
  const problems: string[] = [];
  for (const { id, body } of directJobs(file, doc)) {
    if (!("timeout-minutes" in body)) {
      problems.push(`${id}: no timeout-minutes`);
      continue;
    }
    const value = body["timeout-minutes"];
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
      problems.push(
        `${id}: timeout-minutes must be a positive integer literal, got ${JSON.stringify(value)}`,
      );
    }
  }
  return problems;
}
