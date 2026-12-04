/**
 * UNIT — every direct job in every `gco-*` reusable declares a measured budget
 * (devkit/rules/reusable-workflows.md §13).
 *
 * The file set is read from the directory, never a list, and nothing pins a count
 * or a value: adding a reusable needs no edit here. T2 proves the scan is not
 * vacuous, and T3 proves the real parse path sees a missing key in a real file.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process
 * signal handlers and would turn this fast PR gate into an acceptance run.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { DEVKIT_ROOT } from "../harness/devkit-root.js";
import {
  directJobs,
  jobTimeoutProblems,
  reusableWorkflowFiles,
} from "../harness/job-timeout.js";

const WORKFLOWS = path.join(DEVKIT_ROOT, ".github", "workflows");

/** The six jobs gco-devkit#328 found without a budget, the two website ones under their current names. */
const ONCE_UNTIMED = [
  "gco-website-psi.yml#psi_analysis",
  "gco-website-vrt-baselines.yml#generate_baselines",
  "gco-osv-scan.yml#osv-scan",
  "gco-publish-npm.yml#publish",
  "gco-secret-scan.yml#secret-scan",
  "gco-semgrep.yml#semgrep",
];

async function readWorkflowText(file: string): Promise<string> {
  return readFile(path.join(WORKFLOWS, file), "utf8");
}

describe("gco-* reusables — every direct job declares timeout-minutes", () => {
  it("T1: every direct job declares a positive integer budget", async () => {
    const problems: string[] = [];
    for (const file of await reusableWorkflowFiles(WORKFLOWS)) {
      problems.push(
        ...jobTimeoutProblems(file, parseYaml(await readWorkflowText(file))),
      );
    }
    expect(problems).toEqual([]);
  });

  it("T2: the scan is not vacuous", async () => {
    const files = await reusableWorkflowFiles(WORKFLOWS);
    expect(files.length).toBeGreaterThan(0);
    const scanned: string[] = [];
    for (const file of files) {
      scanned.push(
        ...directJobs(file, parseYaml(await readWorkflowText(file))).map(
          (job) => job.id,
        ),
      );
    }
    expect(ONCE_UNTIMED.filter((id) => !scanned.includes(id))).toEqual([]);
  });

  it("T3: a real file without its budget line is caught", async () => {
    const file = "gco-secret-scan.yml";
    const text = await readWorkflowText(file);
    expect(jobTimeoutProblems(file, parseYaml(text))).toEqual([]);

    const lines = text.split("\n");
    const kept = lines.filter((line) => !/^\s*timeout-minutes:/.test(line));
    expect(lines.length - kept.length).toBe(1);
    expect(jobTimeoutProblems(file, parseYaml(kept.join("\n")))).toEqual([
      "gco-secret-scan.yml#secret-scan: no timeout-minutes",
    ]);
  });

  it("T4: negative controls", () => {
    const withBudget = (value: unknown): unknown => ({
      jobs: { a: { "runs-on": "ubuntu-latest", "timeout-minutes": value } },
    });

    expect(
      jobTimeoutProblems("x.yml", { jobs: { a: { "runs-on": "ubuntu-latest" } } }),
    ).toEqual(["x.yml#a: no timeout-minutes"]);

    for (const [value, shown] of [
      [0, "0"],
      [-1, "-1"],
      [2.5, "2.5"],
      ["10", '"10"'],
      ["${{ inputs.t }}", '"${{ inputs.t }}"'],
    ] as const) {
      expect(jobTimeoutProblems("x.yml", withBudget(value))).toEqual([
        `x.yml#a: timeout-minutes must be a positive integer literal, got ${shown}`,
      ]);
    }

    expect(jobTimeoutProblems("x.yml", withBudget(10))).toEqual([]);
    expect(
      jobTimeoutProblems("x.yml", {
        jobs: { a: { uses: "./.github/workflows/gco-doctor.yml" } },
      }),
    ).toEqual([]);
    expect(jobTimeoutProblems("x.yml", {})).toEqual(["x.yml: no jobs mapping"]);
  });
});
