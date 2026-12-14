/**
 * UNIT — the heavy-CI gate (gco-portfolio#236).
 *
 * Heavy suites run only on a workflow_dispatch, in a public caller repository, or where the caller sets
 * `vars.GCO_HEAVY_CI` to 'true'. Every job of each gated reusable opens its `if:` with that exact condition: alone, or
 * as `(<gate>) && (<the job's own condition>)`. A job without it runs on every private PR again, which is the cost
 * the gate exists to remove.
 *
 * gco-go-ci stays ungated: freerun's required `Slot CI` aggregate needs its jobs to run. Every generated caller of a
 * gated reusable declares `workflow_dispatch`, or its suite could never run in CI. No workflow that holds a gated job or
 * calls a gated reusable declares a `schedule`: in a private repository every cron run would start only to skip.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process
 * signal handlers and would turn this fast PR gate into an acceptance run.
 */

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { DEVKIT_ROOT } from "../harness/devkit-root.js";
import {
  bareCondition,
  HEAVY_CI_GATE as GATE,
  splitHeavyCiGate,
} from "../harness/heavy-ci-gate.js";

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
  return typeof value === "string" ? bareCondition(value) : undefined;
}

/** Whether `expr` is the gate alone, or the gate ANDed in front of one parenthesised condition. */
function opensWithGate(expr: string | undefined): boolean {
  return expr !== undefined && splitHeavyCiGate(expr) !== undefined;
}

/** A condition that limits a job to dispatch, a public repository or the heavy-CI variable. */
const DISPATCH_ONLY = /workflow_dispatch|GCO_HEAVY_CI|repository\.(?:visibility|private)/;

/** Whether `text` declares a `schedule` trigger: as an `on:` key, or in an inline `on:` list. */
function hasSchedule(text: string): boolean {
  return /^ {2}schedule:/m.test(text) || /^on:.*\bschedule\b/m.test(text);
}

/** A `uses:` of a gated reusable, cross-repo (`.../gco-x.yml@ref`) or local (`./.github/workflows/gco-x.yml`). */
function callsGated(text: string): boolean {
  return GATED.some((file) =>
    new RegExp(`^\\s*uses:\\s*\\S*\\.github/workflows/${file.replace(".", "\\.")}(?:@|\\s|$)`, "m").test(text),
  );
}

/** Every workflow devkit ships or generates: its own `.github/workflows/*.yml` and every caller template. */
async function allWorkflows(): Promise<{ file: string; text: string }[]> {
  const out: { file: string; text: string }[] = [];
  for (const entry of await readdir(WORKFLOWS)) {
    if (/\.ya?ml$/.test(entry)) out.push({ file: entry, text: await read(entry) });
  }
  for (const entry of await readdir(TEMPLATES, { recursive: true })) {
    if (!/\.ya?ml(?:\.eta)?$/.test(entry)) continue;
    out.push({ file: `templates/${entry}`, text: await readFile(path.join(TEMPLATES, entry), "utf8") });
  }
  return out;
}

/** The workflows that would start a run on a cron only for the gate to skip it. */
function scheduledGated(workflows: { file: string; text: string }[]): string[] {
  return workflows
    .filter(({ text }) => hasSchedule(text) && (text.includes(GATE) || callsGated(text)))
    .map(({ file }) => file);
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

  it("T2: no job of a reusable a required check depends on is limited to dispatch", async () => {
    const problems: string[] = [];
    for (const file of UNGATED) {
      const doc = parseYaml(await read(file)) as { jobs: Record<string, unknown> };
      for (const [id, job] of Object.entries(doc.jobs)) {
        const expr = condition(job);
        if (expr !== undefined && DISPATCH_ONLY.test(expr)) problems.push(`${file}#${id}`);
      }
    }
    expect(problems).toEqual([]);
    expect(DISPATCH_ONLY.test(GATE)).toBe(true);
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
      `(${GATE.replace("== 'public'", "!= 'private'")}) &&`,
    );
    expect(reworded).not.toBe(text);
    expect(ungatedJobs(file, parseYaml(reworded))).toEqual([`${file}#bundle-size`]);
  });

  it("T6: no workflow with a gated job, or calling a gated reusable, declares a schedule", async () => {
    const workflows = await allWorkflows();
    expect(workflows.some(({ file }) => file === "templates/mobile/e2e-android.yml.eta")).toBe(true);
    expect(scheduledGated(workflows)).toEqual([]);

    // Negative controls: a cron put back on a real caller, or on a reusable, is caught.
    const caller = workflows.find(({ file }) => file === "templates/mobile/e2e-android.yml.eta")!;
    const withCron = caller.text.replace("on:\n", "on:\n  schedule:\n    - cron: '0 6 * * *'\n");
    expect(withCron).not.toBe(caller.text);
    expect(scheduledGated([{ ...caller, text: withCron }])).toEqual([caller.file]);
    const local = "on:\n  schedule:\n    - cron: '0 6 * * *'\njobs:\n  ci:\n    uses: ./.github/workflows/gco-e2e-ci.yml\n";
    expect(scheduledGated([{ file: "local.yml", text: local }])).toEqual(["local.yml"]);
    expect(scheduledGated([{ file: "inline.yml", text: `on: [push, schedule]\njobs:\n  a:\n    if: ${GATE}\n` }])).toEqual([
      "inline.yml",
    ]);
    // An ungated reusable on a cron is fine.
    const ungated = "on:\n  schedule:\n    - cron: '0 6 * * *'\njobs:\n  ci:\n    uses: ./.github/workflows/gco-go-ci.yml\n";
    expect(scheduledGated([{ file: "go.yml", text: ungated }])).toEqual([]);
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
    expect(splitHeavyCiGate(`(${GATE}) && (inputs.x)`)).toEqual({ inner: "inputs.x" });
    expect(splitHeavyCiGate(GATE)).toEqual({ inner: undefined });
    // The old gate, which a null repository on a schedule event would open, is not the gate.
    expect(opensWithGate(GATE.replace("visibility == 'public'", "private == false"))).toBe(false);
  });
});
