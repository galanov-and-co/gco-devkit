/**
 * UNIT — the heavy-CI gate (gco-portfolio#236).
 *
 * Heavy suites run only on a workflow_dispatch, in a public caller repository, or where the caller sets
 * `vars.GCO_HEAVY_CI` to 'true'. Every job of each gated reusable opens its `if:` with that exact condition: alone, or
 * as `(<gate>) && (<the job's own condition>)`. A job without it runs on every private PR again, which is the cost
 * the gate exists to remove.
 *
 * gco-go-ci stays ungated: freerun's required `Slot CI` aggregate needs its jobs to run. Every generated caller of a
 * gated reusable declares `workflow_dispatch`, or its suite could never run in CI.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process
 * signal handlers and would turn this fast PR gate into an acceptance run.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { DEVKIT_ROOT } from "../harness/devkit-root.js";
import { HEAVY_CI_GATE as GATE } from "../harness/heavy-ci-gate.js";

const WORKFLOWS = path.join(DEVKIT_ROOT, ".github", "workflows");
const TEMPLATES = path.join(
  DEVKIT_ROOT,
  "tools",
  "create-gco-app",
  "templates",
  ".github",
  "workflows",
);

const GATED = [
  "gco-website-ci.yml",
  "gco-workers-ci.yml",
  "gco-mobile-ci.yml",
  "gco-e2e-ci.yml",
  "gco-mobile-e2e-android.yml",
];

/** Reusables a required check depends on, or light by nature: never behind the gate. */
const UNGATED = [
  "gco-go-ci.yml",
  "gco-openapi-ci.yml",
  "gco-d1-ci.yml",
  "gco-postgres-ci.yml",
  "gco-doctor.yml",
];

/** The generated thin callers of the gated reusables. */
const CALLER_TEMPLATES = [
  "website/ci.yml.eta",
  "worker/ci.yml.eta",
  "mobile/ci.yml.eta",
  "mobile/e2e-android.yml.eta",
  "common/e2e-ci.yml.eta",
];

/** A job's `if`, without a `${{ }}` wrapper; `undefined` when it has none. */
function condition(job: unknown): string | undefined {
  const value = (job as { if?: unknown } | null)?.if;
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  const wrapped = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(text);
  return wrapped ? wrapped[1] : text;
}

/** Whether `expr` is the gate alone, or the gate ANDed in front of one parenthesised condition. */
function opensWithGate(expr: string | undefined): boolean {
  if (expr === undefined) return false;
  if (expr === GATE) return true;
  const prefix = `(${GATE}) && (`;
  if (!expr.startsWith(prefix) || !expr.endsWith(")")) return false;
  // The parenthesis opened after `&&` closes only at the end: `(<gate>) && (a) || (b)` is not gated.
  let depth = 1;
  for (const char of expr.slice(prefix.length, -1)) {
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    if (depth === 0) return false;
  }
  return depth === 1;
}

/** `<file>#<job>` for every job of `doc` whose `if` does not open with the gate. */
function ungatedJobs(file: string, doc: unknown): string[] {
  const jobs = (doc as { jobs?: Record<string, unknown> } | null)?.jobs ?? {};
  return Object.entries(jobs)
    .filter(([, job]) => !opensWithGate(condition(job)))
    .map(([id]) => `${file}#${id}`);
}

async function read(file: string): Promise<string> {
  return readFile(path.join(WORKFLOWS, file), "utf8");
}

describe("heavy-CI gate", () => {
  it("T1: every job of every gated reusable opens its if: with the exact gate", async () => {
    const problems: string[] = [];
    let jobs = 0;
    for (const file of GATED) {
      const doc = parseYaml(await read(file)) as { jobs: Record<string, unknown> };
      jobs += Object.keys(doc.jobs).length;
      problems.push(...ungatedJobs(file, doc));
    }
    expect(problems).toEqual([]);
    expect(jobs).toBeGreaterThanOrEqual(GATED.length);
  });

  it("T2: the reusables a required check depends on stay ungated", async () => {
    for (const file of UNGATED) {
      expect(await read(file), file).not.toContain("GCO_HEAVY_CI");
    }
  });

  it("T3: every generated caller of a gated reusable can be dispatched", async () => {
    for (const file of CALLER_TEMPLATES) {
      const text = await readFile(path.join(TEMPLATES, file), "utf8");
      expect(text, file).toMatch(/^on:[\s\S]*^ {2}workflow_dispatch:/m);
    }
  });

  it("T4: a real job with its gate removed, reworded or reordered is caught", async () => {
    const file = "gco-workers-ci.yml";
    const text = await read(file);
    expect(ungatedJobs(file, parseYaml(text))).toEqual([]);

    const dropped = text.replace(
      `    if: >-\n      ${GATE}\n`,
      "",
    );
    expect(dropped).not.toBe(text);
    expect(ungatedJobs(file, parseYaml(dropped))).toEqual([`${file}#build`]);

    const reworded = text.replace(
      `(${GATE}) &&`,
      `(${GATE.replace("== false", "!= true")}) &&`,
    );
    expect(reworded).not.toBe(text);
    expect(ungatedJobs(file, parseYaml(reworded))).toEqual([`${file}#bundle-size`]);
  });

  it("T5: negative controls", () => {
    expect(opensWithGate(undefined)).toBe(false);
    expect(opensWithGate(GATE)).toBe(true);
    expect(opensWithGate(`(${GATE}) && (inputs.x)`)).toBe(true);
    // ANDed behind, or ORed in front, it no longer gates the job.
    expect(opensWithGate(`inputs.x && (${GATE})`)).toBe(false);
    expect(opensWithGate(`(${GATE}) || (inputs.x)`)).toBe(false);
    expect(opensWithGate(`${GATE} && inputs.x`)).toBe(false);
    expect(opensWithGate(`(${GATE}) && (inputs.x) || (inputs.y)`)).toBe(false);
    expect(condition({ if: `\${{ ${GATE} }}` })).toBe(GATE);
  });
});
