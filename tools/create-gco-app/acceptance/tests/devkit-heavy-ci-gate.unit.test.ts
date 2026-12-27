/**
 * UNIT — the heavy-CI gate (gco-portfolio#236).
 *
 * Heavy jobs run only on a workflow_dispatch, in a public caller repository, or where the caller sets
 * `vars.GCO_HEAVY_CI` to 'true'; light jobs (lint, typecheck, a plain build, unit tests) run on every pull request.
 * HEAVY_CI_JOBS classifies every job of each reusable that holds, or held, heavy work: a heavy job opens its `if:` with
 * that exact condition, alone or as `(<gate>) && (<the job's own condition>)`; a light job is never limited to dispatch
 * and never needs a heavy job; an ungated job opens a browser on every pull request on purpose, so it carries no gate and
 * skips drafts; a job in no list fails, so a new job is classified when it is added. Every other
 * `gco-*-ci.yml` is listed as ungated, so a new CI reusable is classified when it is added. An ungated heavy job runs on every private PR
 * again, the cost the gate exists to remove; a gated light job takes lint and build off private PRs.
 *
 * The reusables with no heavy job stay ungated. Every generated caller of a reusable with a heavy job declares
 * `workflow_dispatch`, or its heavy jobs could never run in CI. No workflow that holds a gated job or calls such a
 * reusable declares a `schedule`: in a private repository every cron run would start only to skip.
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
  HEAVY_CI_JOBS,
  splitHeavyCiGate,
  type JobClasses,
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

/** The reusables classified job by job. */
const CLASSIFIED = Object.keys(HEAVY_CI_JOBS);

/** The reusables that hold a heavy job. */
const GATED = CLASSIFIED.filter((file) => HEAVY_CI_JOBS[file]!.heavy.length > 0);

/** Reusables with no heavy job, which required checks call: never behind the gate. */
const UNGATED = ["gco-ui-library-ci.yml", "gco-openapi-ci.yml", "gco-d1-ci.yml", "gco-postgres-ci.yml", "gco-doctor.yml"];

/** The generated thin callers of the reusables that hold a heavy job. */
const CALLER_TEMPLATES = [
  "website/ci.yml.eta",
  "mobile/e2e-android.yml.eta",
  "common/e2e-ci.yml.eta",
  "go/ci.yml.eta",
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

/** A condition that limits a job to dispatch, a public repository or the heavy-CI variable, or keeps it off PRs. */
const DISPATCH_ONLY =
  /workflow_dispatch|GCO_HEAVY_CI|repository\.(?:visibility|private)|event_name\s*!=\s*'pull_request'(?![^()]*\|\|)/;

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

/**
 * `<file>#<job>: <problem>` for every job of `doc` that breaks its class in `classes`: a heavy job whose `if` does not
 * open with the gate, a light job limited to dispatch or needing a heavy job (it would skip with it), an ungated job
 * limited to dispatch or running on drafts, a job in no list, or a listed job the file lacks.
 */
function misclassifiedJobs(
  file: string,
  doc: unknown,
  classes: JobClasses = HEAVY_CI_JOBS[file]!,
): string[] {
  const jobs = (doc as { jobs?: Record<string, unknown> } | null)?.jobs ?? {};
  const problems: string[] = [];
  for (const [id, job] of Object.entries(jobs)) {
    const expr = condition(job);
    if (classes.heavy.includes(id)) {
      if (!opensWithGate(expr)) problems.push(`${file}#${id}: heavy, not gated`);
    } else if (classes.light.includes(id)) {
      if (expr !== undefined && DISPATCH_ONLY.test(expr)) problems.push(`${file}#${id}: light, gated`);
      const needs = (job as { needs?: unknown } | null)?.needs;
      for (const need of typeof needs === "string" ? [needs] : Array.isArray(needs) ? needs : []) {
        if (classes.heavy.includes(need as string)) problems.push(`${file}#${id}: light, needs heavy ${need}`);
      }
    } else if (classes.ungated?.includes(id)) {
      if (expr !== undefined && DISPATCH_ONLY.test(expr)) problems.push(`${file}#${id}: ungated, gated`);
      if (!expr?.includes("!github.event.pull_request.draft")) problems.push(`${file}#${id}: ungated, runs on drafts`);
    } else {
      problems.push(`${file}#${id}: unclassified`);
    }
  }
  for (const id of [...classes.heavy, ...classes.light, ...(classes.ungated ?? [])]) {
    if (!(id in jobs)) problems.push(`${file}#${id}: listed, missing`);
  }
  return problems;
}

async function read(file: string): Promise<string> {
  return readFile(path.join(WORKFLOWS, file), "utf8");
}

describe("heavy-CI gate", () => {
  it("T1: every job of a reusable with heavy work is classified; heavy jobs open with the gate, light jobs do not", async () => {
    const problems: string[] = [];
    for (const file of CLASSIFIED) {
      const classes = HEAVY_CI_JOBS[file]!;
      expect(classes.heavy.filter((id) => classes.light.includes(id)), file).toEqual([]);
      problems.push(...misclassifiedJobs(file, parseYaml(await read(file))));
    }
    expect(problems).toEqual([]);
  });

  it("T2: no job of an ungated reusable is limited to dispatch; every CI reusable is classified or ungated", async () => {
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

    // A reusable that gates a job is classified job by job; a new CI reusable is listed one way or the other, so its
    // heavy work cannot land ungated unnoticed.
    const unlisted: string[] = [];
    const ciReusables: string[] = [];
    for (const entry of await readdir(WORKFLOWS)) {
      if (!/^gco-.*\.ya?ml$/.test(entry) || CLASSIFIED.includes(entry)) continue;
      if (/^gco-.*-ci\.ya?ml$/.test(entry)) ciReusables.push(entry);
      if (!UNGATED.includes(entry) && (/-ci\.ya?ml$/.test(entry) || (await read(entry)).includes(GATE))) {
        unlisted.push(entry);
      }
    }
    expect(unlisted).toEqual([]);
    expect(ciReusables.length).toBeGreaterThan(0);
  });

  it("T3: every generated caller of a gated reusable can be dispatched", async () => {
    for (const file of CALLER_TEMPLATES) {
      const text = await readFile(path.join(TEMPLATES, file), "utf8");
      expect(text, file).toMatch(/^on:[\s\S]*^ {2}workflow_dispatch:/m);
    }
  });

  it("T4: a real job ungated, a light job gated or needing a heavy one, or a new unclassified job is caught", async () => {
    const file = "gco-go-ci.yml";
    const text = await read(file);
    expect(misclassifiedJobs(file, parseYaml(text))).toEqual([]);

    // The heavy job with its gate dropped.
    const dropped = text.replace(`    if: >-\n      ${GATE}\n`, "");
    expect(dropped).not.toBe(text);
    expect(misclassifiedJobs(file, parseYaml(dropped))).toEqual([`${file}#docker-build: heavy, not gated`]);

    // The heavy job with its gate reworded.
    const reworded = text.replace(`      ${GATE}\n`, `      ${GATE.replace("== 'public'", "!= 'private'")}\n`);
    expect(reworded).not.toBe(text);
    expect(misclassifiedJobs(file, parseYaml(reworded))).toEqual([`${file}#docker-build: heavy, not gated`]);

    // A light job put behind the gate, or taken off pull requests.
    const quality = "  quality:\n    name: Quality Gates\n";
    const lightGated = text.replace(quality, `${quality}    if: ${GATE}\n`);
    expect(lightGated).not.toBe(text);
    expect(misclassifiedJobs(file, parseYaml(lightGated))).toEqual([`${file}#quality: light, gated`]);
    const offPrs = text.replace(quality, `${quality}    if: github.event_name != 'pull_request'\n`);
    expect(misclassifiedJobs(file, parseYaml(offPrs))).toEqual([`${file}#quality: light, gated`]);
    // A draft filter keeps the job on pull requests.
    const draftOnly = text.replace(
      quality,
      `${quality}    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n`,
    );
    expect(misclassifiedJobs(file, parseYaml(draftOnly))).toEqual([]);

    // A light job that needs the heavy one, and would skip with it.
    const needsHeavy = text.replace(quality, `${quality}    needs: [docker-build]\n`);
    expect(misclassifiedJobs(file, parseYaml(needsHeavy))).toEqual([`${file}#quality: light, needs heavy docker-build`]);

    // A new job no list names, gated or not, and a listed job removed.
    const doc = parseYaml(text) as { jobs: Record<string, unknown> };
    const added = { ...doc, jobs: { ...doc.jobs, "new-job": { "runs-on": "ubuntu-latest", if: GATE } } };
    expect(misclassifiedJobs(file, added)).toEqual([`${file}#new-job: unclassified`]);
    const withoutQuality = Object.fromEntries(Object.entries(doc.jobs).filter(([id]) => id !== "quality"));
    expect(misclassifiedJobs(file, { ...doc, jobs: withoutQuality })).toEqual([`${file}#quality: listed, missing`]);
  });

  it("T7: a browser job kept on every pull request is caught when it gets the gate or runs on drafts", async () => {
    const file = "gco-ui-checks.yml";
    const text = await read(file);
    const own = "    if: github.event_name != 'pull_request' || !github.event.pull_request.draft\n";
    const gated = text.replace(own, `    if: ${GATE}\n`);
    expect(gated).not.toBe(text);
    expect(misclassifiedJobs(file, parseYaml(gated))).toEqual([
      `${file}#checks: ungated, gated`,
      `${file}#checks: ungated, runs on drafts`,
    ]);
    expect(misclassifiedJobs(file, parseYaml(text.replace(own, "")))).toEqual([`${file}#checks: ungated, runs on drafts`]);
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
    const ungated = "on:\n  schedule:\n    - cron: '0 6 * * *'\njobs:\n  ci:\n    uses: ./.github/workflows/gco-openapi-ci.yml\n";
    expect(scheduledGated([{ file: "openapi.yml", text: ungated }])).toEqual([]);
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
