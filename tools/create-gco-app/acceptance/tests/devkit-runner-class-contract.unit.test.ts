/**
 * UNIT — the complete runner-routing contract.
 *
 * Every reusable owns each job's fleet or literal-hosted route (`ubuntu-latest`, or
 * `ubuntu-slim` for the short container-free jobs `SLIM_ROUTE_CONTRACT` lists); no reusable
 * interface or current/generated caller may select a runner. The fleet route is
 * the single expression `${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}`. The
 * exact fleet map (target-runner-topology.md's 33 plus Issue Reference, moved by
 * gco-devkit#631, and the jobs `fleet-route-contract.ts` lists since) and the hosted-only inventory below are checked against every local
 * direct job.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process
 * signal handlers and would turn this fast PR gate into an acceptance run.
 */

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { describe, expect, it } from "vitest";

import { DEVKIT_ROOT } from "../harness/devkit-root.js";
import { FLEET_ROUTE_CONTRACT } from "../harness/fleet-route-contract.js";
import { asRecord } from "../harness/reusable-contract.js";
import {
  callerRunnerArgumentProblems,
  callerRunnerArgumentProblemsFromText,
  de13WriteScopes,
  HOSTED_SLIM_LABEL,
  HOSTED_SLIM_MAX_MINUTES,
  jobRoutings,
  reusableRunnerInputProblems,
  routeForRunsOn,
  RUNNER_ROUTE_EXPRESSIONS,
  validateJobRouting,
  validateTokenReach,
  type JobRouting,
  type RunnerRoute,
} from "../harness/runner-class.js";

const WORKFLOWS = path.join(DEVKIT_ROOT, ".github", "workflows");
const WORKFLOW_TEMPLATES = path.join(
  DEVKIT_ROOT,
  "tools",
  "create-gco-app",
  "templates",
  ".github",
  "workflows",
);

/**
 * Hosted-only table, expanded to one entry per job. It is complete for this
 * repository: local direct entries are re-derived from the real workflows below.
 * Entries outside this repository are a ledger nothing here verifies, and it is
 * known to be incomplete (gco-devkit#793).
 */
const HOSTED_ROUTE_CONTRACT = new Set([
  "gco-website-ci.yml#performance_checks",
  "gco-mobile-e2e-android.yml#android-e2e",
  "gco-check-overrides.yml#check-overrides",
  // Pinned by the App key it mints the pull request's token from (gco-devkit#1468).
  "gco-check-overrides.yml#open-pr",
  // Credential-bearing by the hosted-only write-scope rule and by nothing else: it consumes no
  // organisation secret (the reusable declares no `secrets:` block at all), and its
  // only credential is a built-in token carrying `issues: write`. `issues` joined
  // DE13_WRITE_SCOPES with this workflow.
  "gco-mobile-expo-adoptable.yml#expo-adoptable",
  // The caller, landing in nightale. Cross-repo entries are a
  // durable LEDGER, not a derivation — `LOCAL_HOSTED_DIRECT` filters every entry
  // carrying a `/` out before the on-disk comparison — so this row is a forward
  // declaration made in the same change that publishes the reusable it calls.
  "nightale/.github/workflows/expo-adoptable.yml#expo-adoptable",
  // Not credential-bearing — `contents: read`, no secret — but it installs Playwright's WebKit
  // and Firefox, and the fleet image bakes only the chromium of its `ARG PLAYWRIGHT_VERSION`
  // and routes every other Playwright download to a `.invalid` host (operate-runner-fleet.md,
  // "Update the runner image and agent"). Measured on the fleet: job 108782534338 failed with
  // "getaddrinfo ENOTFOUND" at the browser download. Hosted by that exclusion.
  "devkit-i18n-engines.yml#registry-engines",
  // The same browsers, for the tests of `packages/headless-components`.
  "devkit-ci.yml#headless-components",
  // `packages/ui-checks` tests Burmese letters, whose font the job installs.
  "devkit-ci.yml#ui-checks",
  // The Hermes acceptance file, which asserts an x86-64 host (gco-devkit#1311).
  // `# runner-class: architecture-bound` at the job.
  "devkit-ci.yml#acceptance-hosted",
  // The nightly's copy of that job, hosted for the same reason.
  "devkit-acceptance-nightly.yml#acceptance-hosted",
  // The release gate's decision on create-gco-app's release PR: not credential-bearing (`statuses: write` is no
  // write scope of reusable-workflows.md §10 or cicd.md §7), hosted so a verdict never queues behind a busy fleet
  // (`# runner-class: otherwise excluded`).
  "devkit-release-gate.yml#release-gate-decide",
  "gco-cleanup-storage.yml#cleanup-artifacts",
  "gco-cleanup-storage.yml#cleanup-caches",
  // A rotation's CI verify: credential-bearing, pinned by the write-capable secrets it reads to print their sha256
  // prefixes, and the door job by the environment's deploy door token.
  "gco-secret-verify.yml#prefix",
  "gco-secret-verify.yml#door",
  "gco-website-deploy-production.yml#validate-inputs",
  "gco-website-deploy-production.yml#check-release-exists",
  "gco-website-deploy-production.yml#deploy-website-production",
  // The opt-in pseudo-locale scan before a production deploy: pinned with every other job of
  // its workflow by `CLOUDFLARE__CI__WORKERS_RW_TOKEN`, and a job of its own so the deploy job installs nothing.
  "gco-website-deploy-production.yml#pseudo-scan",
  "gco-website-deploy-staging.yml#validate-inputs",
  "gco-website-deploy-staging.yml#deploy-website-staging",
  "gco-mobile-deploy.yml#store-release",
  "gco-mobile-deploy.yml#ota-update",
  "gco-publish-npm.yml#publish",
  "gco-release-deploy-staging.yml#deploy",
  // The production deploy: its built-in token carries `packages: write`
  // to move `prod`, and the deploy job holds production's deploy door token.
  "gco-release-deploy-production.yml#resolve",
  "gco-release-deploy-production.yml#deploy",
  "gco-release-upload-artifacts.yml#upload",
  "gco-release.yml#release-please",
  "gco-workers-deploy.yml#validate",
  "gco-workers-deploy.yml#migrate-d1",
  "gco-workers-deploy.yml#deploy",
  "gco-workers-deploy.yml#pseudo-scan",
  "devkit-publish-manual.yml#publish",
  "devkit-release.yml#release-please",
  "devkit-release.yml#classify",
  "devkit-release.yml#publish-npm",
  "devkit-tag-actions.yml#tag",
  // Credential-bearing, pinned by its write-scoped built-in token: `contents: write`, with which it pushes a Renovate
  // branch's acceptance records.
  "devkit-renovate-records-push.yml#push",
  "gco-infra/.github/workflows/runner-image.yml#build",
  "gco-wiki/.github/workflows/release.yml#release-please",
  "gco-wiki/.github/workflows/release.yml#publish-npm",
  "gco-iam/.github/workflows/check-overrides.yml#check-overrides",
  "gco-iam/.github/workflows/cleanup-storage.yml#cleanup",
  "gco-iam/.github/workflows/fe-deploy-production.yml#deploy",
  "gco-iam/.github/workflows/fe-deploy-staging.yml#deploy",
  "gco-iam/.github/workflows/fe-generate-vrt-baselines.yml#generate",
  "gco-iam/.github/workflows/release.yml#release",
  "gco-iam/.github/workflows/release.yml#upload-release-artifacts",
  "gco-iam/.github/workflows/release.yml#migrate-d1-staging",
  "gco-iam/.github/workflows/release.yml#deploy-staging",
  // The staging deploy moved out of release.yml into a workflow of its own, which
  // release.yml#deploy-staging dispatches (a built-in token carrying `actions: write`).
  "gco-iam/.github/workflows/deploy-staging.yml#deploy",
  "gco-iam/.github/workflows/workers-deploy.yml#deploy",
  "nightale/.github/workflows/check-overrides.yml#check-overrides",
  "nightale/.github/workflows/cleanup-storage.yml#cleanup",
  "nightale/.github/workflows/mobile-app-e2e-android.yml#e2e",
  "nightale/.github/workflows/mobile-deploy.yml#deploy",
  "nightale/.github/workflows/release.yml#release",
  "nightale/.github/workflows/release.yml#upload-release-artifacts",
  "nightale/.github/workflows/release.yml#deploy-staging",
  "nightale/.github/workflows/deploy-staging.yml#deploy",
  "nightale/.github/workflows/renovate.yml#renovate",
]);

/**
 * The hosted jobs on `ubuntu-slim`, GitHub's 1-vCPU container runner at a third of `ubuntu-latest`'s
 * per-minute rate (gco-portfolio#236). Each is short, runs no container and needs no large disk:
 * release-please, the release gate's verdict, the records push, the storage cleanup and the tag move.
 * Every other hosted job stays on `ubuntu-latest`: the Docker publish, the deploys and the VRT
 * baselines need a Docker daemon the slim runner does not have.
 */
const SLIM_ROUTE_CONTRACT = new Set([
  "gco-release.yml#release-please",
  "devkit-release.yml#release-please",
  "devkit-release-gate.yml#release-gate-decide",
  "devkit-renovate-records-push.yml#push",
  "gco-cleanup-storage.yml#cleanup-artifacts",
  "gco-cleanup-storage.yml#cleanup-caches",
  "devkit-tag-actions.yml#tag",
]);

/**
 * The only actions a slim job may call, each a JavaScript action reviewed for no Docker use. A
 * container action, a composite action or a `docker://` image needs a Docker daemon the slim runner
 * lacks, so a new action joins this list only after its `action.yml` is read.
 */
const SLIM_JAVASCRIPT_ACTIONS = new Set([
  "actions/checkout",
  "actions/create-github-app-token",
  "actions/download-artifact",
  "actions/github-script",
  "googleapis/release-please-action",
  "peter-evans/create-pull-request",
]);

const LOCAL_HOSTED_DIRECT = new Set(
  [...HOSTED_ROUTE_CONTRACT].filter(
    (entry) =>
      !entry.includes("/") &&
      entry !== "devkit-publish-manual.yml#publish" &&
      !entry.startsWith("devkit-release.yml#publish-"),
  ),
);

async function workflowFiles(prefix: string): Promise<string[]> {
  const all = await readdir(WORKFLOWS);
  return all
    .filter((file) => file.startsWith(prefix) && file.endsWith(".yml"))
    .sort();
}

async function readWorkflow(file: string): Promise<unknown> {
  return parseYaml(
    await readFile(path.join(WORKFLOWS, file), "utf8"),
  ) as unknown;
}

async function filesRecursively(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(root, entry.name);
      return entry.isDirectory() ? filesRecursively(full) : [full];
    }),
  );
  return paths.flat().sort();
}

function effectivePerms(doc: unknown, jobKey: string): unknown {
  const root = asRecord(doc);
  const job = asRecord(asRecord(root?.["jobs"])?.[jobKey]);
  return job?.["permissions"] ?? root?.["permissions"];
}

/**
 * Every local workflow that can carry a direct job, derived FROM the directory —
 * never a literal beside it. An enumeration of `devkit-*` names silently omitted
 * `devkit-osv-scan`, `devkit-secret-scan`, `devkit-semgrep` and
 * `devkit-publish-manual`, so a direct job added to any of them was invisible here.
 */
async function observedLocalRoutings(): Promise<{
  routings: JobRouting[];
  scanProblems: string[];
  docs: Map<string, unknown>;
}> {
  const files = [
    ...(await workflowFiles("gco-")),
    ...(await workflowFiles("devkit-")),
  ];
  const docs = new Map<string, unknown>();
  const routings: JobRouting[] = [];
  const scanProblems: string[] = [];
  for (const file of files) {
    const doc = await readWorkflow(file);
    docs.set(file, doc);
    const scan = jobRoutings(file, doc);
    routings.push(...scan.routings);
    scanProblems.push(...scan.problems);
  }
  return { routings, scanProblems, docs };
}

const FLEET_EXPRESSION = "${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}";

// A `runner-class:` tag naming an exclusion class. `fleet` is the tag of a routed
// job, so on a literal hosted route it is a tag left behind, not an exclusion.
const isExclusionComment = (line: string): boolean =>
  /^\s*#\s*runner-class:\s*(?!fleet)\S/.test(line);

/**
 * Line numbers of literal `runs-on:` routes that carry no `runner-class`
 * comment. Parsing YAML drops comments, so this reads the raw text: the comment
 * sits between the job's key and its `runs-on:`, or in the comment block
 * directly above the key.
 */
function literalRoutesWithoutExclusionComment(text: string): {
  literal: number;
  missing: number[];
} {
  const lines = text.split("\n");
  const missing: number[] = [];
  let literal = 0;
  lines.forEach((line, index) => {
    const route = /^\s*runs-on:\s*(\S.*)$/.exec(line);
    if (!route || route[1]?.includes("${{")) return;
    literal += 1;
    let cursor = index - 1;
    for (; cursor >= 0 && !/^ {2}[\w-]+:\s*(#.*)?$/.test(lines[cursor] ?? ""); cursor -= 1)
      if (isExclusionComment(lines[cursor] ?? "")) return;
    for (
      cursor -= 1;
      cursor >= 0 && (lines[cursor] ?? "").trimStart().startsWith("#");
      cursor -= 1
    )
      if (isExclusionComment(lines[cursor] ?? "")) return;
    missing.push(index + 1);
  });
  return { literal, missing };
}

/**
 * The three per-class variables the single `GCO_RUNNER` replaced. Assembled, so
 * a repository-wide sweep for the retired names stays empty.
 */
const RETIRED_VARIABLES = ["LIGHT", "GENERAL", "MEDIUM"].map(
  (tier) => `GCO_RUNNER_${tier}`,
);

describe("reusable-owned runner routing — exact positive contract", () => {
  it("defines exactly two routes: the single fleet expression and literal hosted (ubuntu-latest, or ubuntu-slim)", () => {
    expect(RUNNER_ROUTE_EXPRESSIONS).toEqual({
      FLEET: FLEET_EXPRESSION,
      HOSTED: "ubuntu-latest",
    });
    expect(HOSTED_SLIM_LABEL).toBe("ubuntu-slim");
  });

  it("routes every local fleet job through the single expression, spelled exactly", async () => {
    const { routings } = await observedLocalRoutings();
    const fleet = routings.filter((routing) => routing.runsOn.includes("vars."));
    // 36 -> 37: `devkit-ci.yml#acceptance-parity` joined, the acceptance parity guard on every PR.
    // 37 -> 38: `devkit-ci.yml#acceptance` joined, the acceptance suite's fleet shards.
    // 38 -> 39: `devkit-ci.yml#planner` joined, which packs the acceptance matrix and sets its flags.
    // 39 -> 40: `devkit-ci.yml#acceptance-ledger` joined, which checks the union of the run's ledgers.
    // 40 -> 43: `devkit-acceptance-nightly.yml`'s planner, shards and ledger job joined.
    // 43 -> 53: the ten fleet jobs of `gco-website-ci.yml` and `gco-website-psi.yml` joined (the frontend-to-website rename).
    // 53 -> 54: `devkit-ci.yml#release-gate` joined, which posts the release gate status on every other PR.
    // 54 -> 55: `devkit-renovate-records.yml#write` joined, which writes a Renovate branch's acceptance records.
    // 55 -> 56: `gco-e2e-ci.yml#e2e_report` joined, which merges the E2E shards' reports.
    // 56 -> 57: `gco-e2e-ci.yml#e2e_shards` joined, the E2E suite's shard matrix.
    // 57 -> 47: the ten fleet jobs of the frontend CI and PSI reusables left with them.
    // 47 -> 48: `devkit-acceptance-nightly.yml#test` joined, the workspace test shards a push to `main` no longer runs.
    // 48 -> 49: `devkit-deferred-updates.yml#pull-request` joined, the deferred-updates check on a Renovate config PR.
    // 49 -> 50: `devkit-release-age-exceptions.yml#pull-request` joined, the release-age check on a PR that changes it.
    // 50 -> 49: that job left; the check runs inside `gco-secret-scan.yml` on every repository's pull requests.
    // 49 -> 51: `gco-ui-checks.yml`'s two jobs joined, the browser checks and their joined report.
    // 51 -> 52: `gco-ui-library-ci.yml#quality` joined, the light checks of a project's shared UI library.
    // 52 -> 51: `gco-website-ci.yml#accessibility_tests` left; `gco-ui-checks.yml#checks` checks the pages.
    expect(fleet).toHaveLength(51);
    expect([...new Set(fleet.map((routing) => routing.runsOn))]).toEqual([
      FLEET_EXPRESSION,
    ]);
  });

  // 38 -> 39 and 36 -> 37: `devkit-ci.yml#acceptance-parity` joined, a local fleet job.
  // 39 -> 40 and 37 -> 38: `devkit-ci.yml#acceptance` joined, a local fleet job, the acceptance suite's shards.
  // 40 -> 41 and 38 -> 39: `devkit-ci.yml#planner` joined, a local fleet job, the acceptance planner.
  // 41 -> 42 and 39 -> 40: `devkit-ci.yml#acceptance-ledger` joined, a local fleet job, the acceptance ledger check.
  // 42 -> 45 and 40 -> 43: `devkit-acceptance-nightly.yml`'s planner, shards and ledger job joined, local fleet jobs.
  // 45 -> 55 and 43 -> 53: the ten website fleet jobs joined, twins of the frontend ones (the rename).
  // 55 -> 56 and 53 -> 54: `devkit-ci.yml#release-gate` joined, a local fleet job, the release gate status.
  // 56 -> 57 and 54 -> 55: `devkit-renovate-records.yml#write` joined, a local fleet job holding no secret.
  // 57 -> 58 and 55 -> 56: `gco-e2e-ci.yml#e2e_report` joined, a local fleet job holding no secret.
  // 58 -> 59 and 56 -> 57: `gco-e2e-ci.yml#e2e_shards` joined, a local fleet job, the E2E suite's shard matrix.
  // 59 -> 49 and 57 -> 47: the ten fleet jobs of the frontend reusables left with them; the website ones stay.
  // 49 -> 50 and 47 -> 48: `devkit-acceptance-nightly.yml#test` joined, a local fleet job, the nightly's test shards.
  // 50 -> 51 and 48 -> 49: `devkit-deferred-updates.yml#pull-request` joined, a local fleet job holding no secret.
  // 51 -> 52 and 49 -> 50: `devkit-release-age-exceptions.yml#pull-request` joined, a local fleet job holding no secret.
  // 52 -> 51 and 50 -> 49: it left; `gco-secret-scan.yml` runs the check.
  // 51 -> 53 and 49 -> 51: `gco-ui-checks.yml#checks` and `#report` joined, local fleet jobs.
  // 53 -> 54 and 51 -> 52: `gco-ui-library-ci.yml#quality` joined, a local fleet job.
  // 54 -> 53 and 52 -> 51: `gco-website-ci.yml#accessibility_tests` left.
  it("pins the complete 53-job fleet map and re-derives all 51 local entries", async () => {
    expect(FLEET_ROUTE_CONTRACT.size).toBe(53);
    const expectedLocal = new Map(
      [...FLEET_ROUTE_CONTRACT].filter(([identity]) => !identity.includes("/")),
    );
    expect(expectedLocal.size).toBe(51);

    const { routings, scanProblems } = await observedLocalRoutings();
    const actualFleet = new Map<string, RunnerRoute>();
    const problems: string[] = [...scanProblems];
    for (const routing of routings) {
      const identity = `${routing.workflowFile}#${routing.jobKey}`;
      const expected = expectedLocal.get(identity);
      problems.push(...validateJobRouting(routing, expected));
      if (routing.route && routing.route !== "HOSTED")
        actualFleet.set(identity, routing.route);
    }
    expect(problems, problems.join("\n")).toEqual([]);
    expect([...actualFleet].sort()).toEqual([...expectedLocal].sort());
  });

  it("keeps every local hosted exclusion literal, including Lighthouse after the split", async () => {
    // 57 -> 58: `gco-issues-schema-verify.yml#verify` joined, hosted for the two independent
    // reasons recorded beside its entry above.
    // 58 -> 59: `devkit-i18n-engines.yml#registry-engines` joined, hosted because the fleet
    // cannot install its browsers (recorded beside its entry above).
    // 59 -> 58: `gco-issue-reference.yml#issue-reference` left for the fleet route: its
    // fork pull request exclusion cannot occur in a private repository with forking
    // disabled (gco-devkit#631).
    // 58 -> 60: the two `#pseudo-scan` jobs of the production deploy reusables joined, pinned
    // with the rest of their workflows (recorded beside their entries above).
    // 60 -> 59: `gco-wiki/.github/workflows/ci.yml#validate` left the ledger: it is a fleet
    // route (`# runner-class: fleet`), read in gco-wiki on 2026-10-06.
    // 59 -> 58: `gco-infra/.github/workflows/postgres-image.yml#build` left the ledger: the
    // workflow was deleted with the hub draft (gco-infra#498).
    // 58 -> 62: the production deploy reusable's `#resolve` and `#deploy` joined, and the
    // staging deploy callers gco-iam and nightale moved out of release.yml (recorded beside
    // their entries above).
    // 62 -> 60: `gco-go-deploy.yml#validate` and `#deploy` left with the reusable, deleted
    // once no repository called it.
    // 60 -> 61 -> 60: a one-off retag of vrt-runner's release parts joined and left with its
    // workflow once it had run.
    // 60 -> 61: `devkit-ci.yml#acceptance-visual` joined, hosted for the amd64 `vrt-runner` image
    // (recorded beside its entry above).
    // 61 -> 62: `devkit-acceptance-nightly.yml#acceptance-visual` joined, the nightly's visual job.
    // 62 -> 64: `devkit-ci.yml#acceptance-hermes` and the nightly's copy joined, hosted for the x86-64 `hermesc`.
    // 64 -> 73: the nine hosted jobs of the website reusables joined, twins of the frontend ones (the
    // rename).
    // 73 -> 74: `devkit-release-gate.yml#release-gate-decide` joined, hosted so a verdict never queues behind a busy
    // fleet (recorded beside its entry above).
    // 74 -> 76: the `renovate-dispatch` jobs of `devkit-release.yml` and `devkit-publish-manual.yml`
    // joined, hosted for their `actions: write` token (recorded beside their entries above).
    // 76 -> 77: `devkit-renovate-records-push.yml#push` joined, pinned by the App key (recorded beside its entry above).
    // 77 -> 75: each workflow's visual and Hermes jobs merged into its `acceptance-hosted`.
    // 75 -> 76: `gco-check-overrides.yml#open-pr` joined, pinned by the App key (recorded beside its entry above).
    // 76 -> 77: `devkit-ci.yml#acceptance-stop` joined, hosted for its `actions: write` token (recorded beside its
    // entry above).
    // 77 -> 68: the nine hosted jobs of the frontend reusables left with them; the website ones stay.
    // 68 -> 70: `gco-secret-verify.yml`'s `#prefix` and `#door` joined, pinned by the secrets they read (recorded
    // beside their entries above).
    // 70 -> 71: `devkit-deferred-updates.yml#weekly` joined, pinned by the App key (recorded beside its entry above).
    // 71 -> 70: `devkit-ci.yml#acceptance-stop` left: pull requests on the then-private repository ran no acceptance
    // (galanov-and-co/gco-portfolio#236), so there is no fleet entry left to stop.
    // 70 -> 71: `devkit-release-age-exceptions.yml#weekly` joined, pinned by the App key (recorded beside its entry above).
    // 71 -> 69: the `renovate-dispatch` jobs left: a publish no longer starts a Renovate run (gco-portfolio#236).
    // 69 -> 70: `devkit-release-age-exceptions.yml#cleanup` joined, pinned by the App key (recorded beside its entry above).
    // 70 -> 71: `devkit-merge-updates.yml#merge` joined, pinned by the App key (recorded beside its entry above).
    // 71 -> 70: `gco-issues-schema-verify.yml#verify` left with its workflow; the schema check runs from gco-portfolio.
    // 70 -> 65: `devkit-renovate.yml#renovate`, `devkit-deferred-updates.yml#weekly`, `devkit-merge-updates.yml#merge`
    // and `devkit-release-age-exceptions.yml`'s `#weekly` and `#cleanup` left; these jobs run from gco-portfolio.
    // 65 -> 66: `devkit-ci.yml#headless-components` joined, hosted for its Firefox and WebKit.
    // 66 -> 67: `devkit-ci.yml#ui-checks` joined, hosted for the font it installs.
    // 67 -> 65: the website's screenshot comparison in the pinned image left, and the workflow that wrote its baselines.
    // 65 -> 63: `gco-publish-docker.yml#publish` and `devkit-release.yml#publish-docker` left; this repository publishes
    // no Docker image.
    expect(HOSTED_ROUTE_CONTRACT.size).toBe(63);
    const { routings, scanProblems } = await observedLocalRoutings();
    expect(scanProblems, scanProblems.join("\n")).toEqual([]);
    const actualHosted = new Set(
      routings
        .filter((routing) => routing.route === "HOSTED")
        .map((routing) => `${routing.workflowFile}#${routing.jobKey}`),
    );
    expect([...actualHosted].sort()).toEqual([...LOCAL_HOSTED_DIRECT].sort());

    const pageWeight = routings.find(
      (routing) =>
        routing.workflowFile === "gco-website-ci.yml" &&
        routing.jobKey === "page_weight_budgets",
    );
    const lighthouse = routings.find(
      (routing) =>
        routing.workflowFile === "gco-website-ci.yml" &&
        routing.jobKey === "performance_checks",
    );
    expect(pageWeight?.jobName).toBe("Page Weight Budgets");
    expect(pageWeight?.route).toBe("FLEET");
    expect(lighthouse?.jobName).toBe("Performance Tests");
    expect(lighthouse?.route).toBe("HOSTED");
  });

  it("puts exactly the listed jobs on ubuntu-slim, each budgeted under its 15-minute cap", async () => {
    const { routings, docs } = await observedLocalRoutings();
    const slim = routings.filter((routing) => routing.runsOn === HOSTED_SLIM_LABEL);
    expect(slim.map((routing) => `${routing.workflowFile}#${routing.jobKey}`).sort()).toEqual(
      [...SLIM_ROUTE_CONTRACT].sort(),
    );
    const problems: string[] = [];
    for (const routing of slim) {
      const job = asRecord(asRecord(asRecord(docs.get(routing.workflowFile))?.["jobs"])?.[routing.jobKey]);
      const budget = job?.["timeout-minutes"];
      if (typeof budget !== "number" || budget > HOSTED_SLIM_MAX_MINUTES)
        problems.push(`${routing.workflowFile}#${routing.jobKey}: timeout-minutes ${String(budget)}`);
      // The slim runner has no Docker daemon: a container step or service cannot start there.
      if (job?.["container"] !== undefined || job?.["services"] !== undefined)
        problems.push(`${routing.workflowFile}#${routing.jobKey}: declares a container or service`);
      const steps = Array.isArray(job?.["steps"]) ? (job["steps"] as unknown[]) : [];
      for (const step of steps) {
        const record = asRecord(step);
        const uses = record?.["uses"];
        const run = record?.["run"];
        if (typeof uses === "string" && !SLIM_JAVASCRIPT_ACTIONS.has(uses.split("@")[0] ?? ""))
          problems.push(`${routing.workflowFile}#${routing.jobKey}: ${uses} is not a listed JavaScript action`);
        if (typeof run === "string" && /\bdocker\b/.test(run))
          problems.push(`${routing.workflowFile}#${routing.jobKey}: a step runs Docker`);
      }
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("every literal hosted route carries its runner-class exclusion comment", async () => {
    const { routings } = await observedLocalRoutings();
    const hosted = routings.filter((routing) => routing.route === "HOSTED");
    const files = [
      ...(await workflowFiles("gco-")),
      ...(await workflowFiles("devkit-")),
    ];
    // A workflow under neither prefix would be read by neither scan.
    const onDisk = (await readdir(WORKFLOWS)).filter((file) => /\.ya?ml$/.test(file));
    expect([...files].sort()).toEqual(onDisk.sort());
    const missing: string[] = [];
    let literal = 0;
    for (const file of files) {
      const scan = literalRoutesWithoutExclusionComment(
        await readFile(path.join(WORKFLOWS, file), "utf8"),
      );
      literal += scan.literal;
      missing.push(...scan.missing.map((line) => `${file}:${line}`));
    }
    // The raw-text scan and the parsed routing must see the same jobs, or one
    // of them stopped reading the files.
    expect(literal).toBeGreaterThan(0);
    expect(literal).toBe(hosted.length);
    expect(missing, missing.join("\n")).toEqual([]);
  });

  // 28 -> 29: `gco-issues-schema-verify.yml` joined the reusable surface.
  // 29 -> 30: `gco-postgres-ci.yml` joined: a Postgres database package's generated-file check.
  // 30 -> 31: `gco-release-deploy-production.yml` joined: the production deploy through the deploy door. The count is a
  // tripwire on the DIRECTORY, so a reusable added or deleted has to be acknowledged here
  // rather than slipping past every assertion below it.
  // 31 -> 30: `gco-go-deploy.yml` deleted once no repository called it.
  // 30 -> 35: the five `gco-website-*` reusables joined beside their frontend twins (the rename).
  // 35 -> 30: the five frontend reusables deleted once no repository called them.
  // 30 -> 31: `gco-secret-verify.yml` joined: a rotation's CI verify, moved from gco-infra.
  // 31 -> 30: `gco-issues-schema-verify.yml` deleted; the schema check runs from gco-portfolio.
  // 30 -> 32: `gco-ui-checks.yml` joined, the browser checks, and `gco-ui-library-ci.yml`, a UI library's CI.
  // 32 -> 31: the workflow that wrote a website's screenshot baselines left.
  // 31 -> 30: `gco-publish-docker.yml` left; this repository publishes no Docker image.
  it("all 30 reusables expose no runner-selection input", async () => {
    const files = await workflowFiles("gco-");
    expect(files).toHaveLength(30);
    const problems: string[] = [];
    for (const file of files) {
      problems.push(
        ...reusableRunnerInputProblems(file, await readWorkflow(file)),
      );
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("no fleet route carries a hosted-only write-scoped built-in token", async () => {
    const { routings, docs, scanProblems } = await observedLocalRoutings();
    const problems: string[] = [...scanProblems];
    for (const routing of routings) {
      problems.push(
        ...validateTokenReach(
          `${routing.workflowFile}#${routing.jobKey}`,
          routing.route,
          effectivePerms(docs.get(routing.workflowFile), routing.jobKey),
        ),
      );
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("every local workflow declares explicit permissions, and no reusable job overrides", async () => {
    // cicd.md §7 requires the block in EVERY workflow, so the missing-block sweep covers
    // gco-devkit's own triggered workflows too — it previously ran over `gco-` alone and
    // could not see devkit-tag-actions.yml having none. The job-override ban stays
    // reusable-only: a triggered workflow legitimately elevates one job (devkit-ci.yml,
    // devkit-tag-actions.yml).
    const missing: string[] = [];
    const overrides: string[] = [];
    const reusables = await workflowFiles("gco-");
    for (const file of [...reusables, ...(await workflowFiles("devkit-"))]) {
      const doc = await readWorkflow(file);
      const root = asRecord(doc);
      if (!asRecord(root?.["permissions"])) missing.push(file);
      if (!reusables.includes(file)) continue;
      for (const [jobKey, rawJob] of Object.entries(
        asRecord(root?.["jobs"]) ?? {},
      )) {
        if (asRecord(rawJob)?.["permissions"] !== undefined)
          overrides.push(`${file}#${jobKey}`);
      }
    }
    expect(missing, `missing permissions: ${missing.join(", ")}`).toEqual([]);
    expect(
      overrides,
      `job permission overrides: ${overrides.join(", ")}`,
    ).toEqual([]);
  });
});

/**
 * §8's recorded omissions: the reusables behind a required check, which must never cancel
 * a run (`gco-issue-reference.yml`'s header says why). Held equal to
 * `requiredCheckReusables()` below, so the two cannot drift.
 */
const NO_GROUP_BY_DESIGN = [
  "gco-doctor.yml",
  "gco-issue-reference.yml",
  "gco-secret-scan.yml",
  "gco-ui-checks.yml",
  "gco-ui-library-ci.yml",
];

/**
 * Derived, never listed: every composed context in `tools/gh-repo-config/required-checks.json` is
 * `<caller job> / <job name>`, and names a reusable job by its `name:`. A job that calls a reusable of ours adds
 * ` / <job name>` of that one, and a matrix ends the name with its values in brackets.
 */
async function requiredCheckReusables(): Promise<string[]> {
  const record = JSON.parse(
    await readFile(
      path.join(DEVKIT_ROOT, "tools", "gh-repo-config", "required-checks.json"),
      "utf8",
    ),
  ) as { repos: Record<string, string[]> };
  const jobsOf = async (file: string) =>
    Object.values(asRecord(asRecord(await readWorkflow(file))?.["jobs"]) ?? {}).map(asRecord);
  const files = new Set<string>();
  const follow = async (candidates: string[], names: string[]): Promise<boolean> => {
    if (names.length === 0) return true;
    let found = false;
    for (const file of candidates) {
      for (const job of await jobsOf(file)) {
        if (job?.["name"] !== names[0]) continue;
        const called = /^\.\/\.github\/workflows\/(.+)$/.exec(String(job?.["uses"]))?.[1];
        // A job that calls another reusable reports nothing itself, only through that one.
        if ((called !== undefined) !== names.length > 1) continue;
        if (!(await follow(called ? [called] : [], names.slice(1)))) continue;
        files.add(file);
        found = true;
      }
    }
    return found;
  };
  const reusables = await workflowFiles("gco-");
  const contexts = new Set(
    Object.values(record.repos).flat().filter((context) => context.includes(" / ")),
  );
  for (const context of contexts) {
    const names = context.split(" / ").slice(1).map((name) => name.replace(/ \([^)]*\)$/, ""));
    expect(await follow(reusables, names), `no reusable reports ${context}`).toBe(true);
  }
  return [...files].sort();
}

/** Every `concurrency` a workflow declares: `<file>` at workflow level, `<file>#<job>` per job. */
function concurrencyPlaces(file: string, doc: unknown): string[] {
  const root = asRecord(doc);
  const places = root?.["concurrency"] !== undefined ? [file] : [];
  for (const [jobKey, job] of Object.entries(asRecord(root?.["jobs"]) ?? {})) {
    if (asRecord(job)?.["concurrency"] !== undefined) places.push(`${file}#${jobKey}`);
  }
  return places;
}

describe("gco-* reusables — every one declares a safe concurrency group", () => {
  /**
   * The exhaustive reviewed inventory of reusables whose group is effectively the
   * caller ref alone, each with the reason one call per repository per run makes that
   * safe. Its whole value is being exhaustive, so an entry is added only with a reason.
   */
  const REF_ONLY_BY_DESIGN = [
    // One override check per repository.
    "gco-check-overrides.yml",
    // One scheduled storage cleanup per repository.
    "gco-cleanup-storage.yml",
    // One dependency scan per repository — the whole lockfile set, not a per-path call.
    "gco-osv-scan.yml",
    // One production deploy of an app at a time, whatever the tag: the group keys on the
    // repository and `prod`, never on `inputs.tag`, so two dispatches queue rather than deploy
    // two sets at once (cicd.md §12), and `cancel-in-progress: false` cancels neither.
    "gco-release-deploy-production.yml",
    // One release-please run per repository.
    "gco-release.yml",
  ];

  it("every other reusable declares a concurrency block", async () => {
    const missing: string[] = [];
    for (const file of await workflowFiles("gco-")) {
      if (NO_GROUP_BY_DESIGN.includes(file)) continue;
      const doc = await readWorkflow(file);
      if (!asRecord(asRecord(doc)?.["concurrency"])?.["group"])
        missing.push(file);
    }
    expect(missing, `no concurrency group in ${missing.join(", ")}`).toEqual(
      [],
    );
  });

  it("only known one-call-per-repository reusables key on the ref alone", async () => {
    const refOnly: string[] = [];
    for (const file of await workflowFiles("gco-")) {
      const doc = await readWorkflow(file);
      const group = asRecord(asRecord(doc)?.["concurrency"])?.["group"];
      if (typeof group !== "string") continue;
      // `inputs.*` is the ONLY accepted discriminator. `github.workflow` is not one:
      // inside a called workflow it resolves to the caller's workflow name, which is
      // identical across every invocation in a single run — exactly the property
      // `devkit/rules/reusable-workflows.md` §8 cites when ruling `github.ref` alone
      // insufficient. A group keyed on it is ref-only in effect and belongs in the
      // reviewed inventory below, not silently outside it.
      if (!group.includes("inputs.")) refOnly.push(file);
    }
    expect(
      refOnly.sort(),
      "a reusable started keying on the caller ref alone; two invocations in one run " +
        "would share the group and cancel one another",
    ).toEqual(REF_ONLY_BY_DESIGN);
  });
});

describe("gco-* reusables behind a required check — no concurrency group", () => {
  /**
   * A required check must never end cancelled in its newest check suite: the ruleset
   * reads that suite, so a cancelled run there blocks the merge while an older suite on
   * the same commit shows green. One commit can draw several events at once — a pull
   * request created with a label fires `opened` and `labeled` in the same second — and
   * a concurrency group cancels one of them: `cancel-in-progress: true` the running one,
   * and any group, even with `cancel-in-progress: false`, the pending one when a third
   * arrives. So neither a reusable that backs a required context nor any caller of it
   * declares a group, at workflow or job level.
   */
  it("the recorded omissions are exactly the reusables a required context names", async () => {
    expect(await requiredCheckReusables()).toEqual(NO_GROUP_BY_DESIGN);
  });

  it("none of them declares a concurrency group, at workflow or job level", async () => {
    const grouped: string[] = [];
    for (const file of await requiredCheckReusables()) {
      grouped.push(...concurrencyPlaces(file, await readWorkflow(file)));
    }
    expect(
      grouped,
      "a required-check reusable can cancel a run in its newest check suite",
    ).toEqual([]);
  });

  it("no devkit or generated caller of them declares a concurrency group", async () => {
    const reusables = await requiredCheckReusables();
    const candidates = [
      ...(await workflowFiles("devkit-")).map((file) => path.join(WORKFLOWS, file)),
      ...(await filesRecursively(WORKFLOW_TEMPLATES)).filter((file) =>
        /\.ya?ml(?:\.eta)?$/.test(file),
      ),
    ];
    const callers: string[] = [];
    const grouped: string[] = [];
    for (const file of candidates) {
      const text = await readFile(file, "utf8");
      if (!reusables.some((r) => text.includes(`.github/workflows/${r}@`))) continue;
      const name = path.relative(DEVKIT_ROOT, file);
      callers.push(name);
      // Text, not YAML: the `.eta` templates are not YAML until rendered.
      if (/^\s*concurrency:/m.test(text)) grouped.push(name);
    }
    expect(callers.sort()).toEqual([
      ".github/workflows/devkit-issue-reference.yml",
      ".github/workflows/devkit-secret-scan.yml",
      "tools/create-gco-app/templates/.github/workflows/common/gco-doctor.yml.eta",
      "tools/create-gco-app/templates/.github/workflows/common/issue-reference.yml",
      "tools/create-gco-app/templates/.github/workflows/common/secret-scan.yml.eta",
      "tools/create-gco-app/templates/.github/workflows/ui-library/ci.yml.eta",
    ]);
    expect(
      grouped,
      "a caller's group cancels the required check's run as surely as the reusable's",
    ).toEqual([]);
  });
});

describe("runner routing callers — current and generated negative controls", () => {
  it("no current devkit caller passes a runner argument", async () => {
    const files = await workflowFiles("devkit-");
    const problems: string[] = [];
    let callsSeen = 0;
    for (const file of files) {
      const audit = callerRunnerArgumentProblems(
        file,
        await readWorkflow(file),
      );
      callsSeen += audit.callsSeen;
      problems.push(...audit.problems);
    }
    expect(callsSeen).toBeGreaterThan(0);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("no generated caller template passes a runner argument", async () => {
    const files = (await filesRecursively(WORKFLOW_TEMPLATES)).filter((file) =>
      /\.ya?ml(?:\.eta)?$/.test(file),
    );
    const problems: string[] = [];
    let callsSeen = 0;
    for (const file of files) {
      const relative = path.relative(WORKFLOW_TEMPLATES, file);
      const audit = callerRunnerArgumentProblemsFromText(
        relative,
        await readFile(file, "utf8"),
      );
      callsSeen += audit.callsSeen;
      problems.push(...audit.problems);
    }
    expect(files.length).toBeGreaterThan(20);
    expect(callsSeen).toBeGreaterThan(20);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("runner routing rules — meaningful negative proofs", () => {
  const routing = (runsOn: string): JobRouting => ({
    workflowFile: "fixture.yml",
    jobKey: "build",
    jobName: "Build",
    runsOn,
    route: routeForRunsOn(runsOn),
  });

  it("reports a literal hosted route that lost its runner-class comment", () => {
    const job = (above: string, between: string, runsOn: string): string =>
      ["jobs:", above, "  build:", "    name: Build", between, `    runs-on: ${runsOn}`]
        .filter((line) => line !== "")
        .join("\n");
    const comment = "# runner-class: publishing";
    expect(
      literalRoutesWithoutExclusionComment(job("", "", "ubuntu-latest")),
    ).toEqual({ literal: 1, missing: [4] });
    expect(
      literalRoutesWithoutExclusionComment(
        job("", "    # an unrelated note", "ubuntu-latest"),
      ).missing,
    ).toEqual([5]);
    expect(
      literalRoutesWithoutExclusionComment(
        job("", `    ${comment}`, "ubuntu-latest"),
      ).missing,
    ).toEqual([]);
    expect(
      literalRoutesWithoutExclusionComment(
        job(`  ${comment}`, "", "ubuntu-latest"),
      ).missing,
    ).toEqual([]);
    // The comment of the job above does not cover this one, however its key is written.
    for (const key of ["  deploy:", "  deploy: # second pass"])
      expect(
        literalRoutesWithoutExclusionComment(
          [job("", `    ${comment}`, "ubuntu-latest"), key, "    runs-on: ubuntu-latest"].join(
            "\n",
          ),
        ).missing,
      ).toEqual([7]);
    // A routed job's tag, or a sentence that only mentions the tag, is not an exclusion.
    for (const stale of [
      "# runner-class: fleet — the job owns its route.",
      "# no longer needs a runner-class exclusion?",
    ])
      expect(
        literalRoutesWithoutExclusionComment(job("", `    ${stale}`, "ubuntu-latest")).missing,
      ).toEqual([5]);
    expect(
      literalRoutesWithoutExclusionComment(job("", "", FLEET_EXPRESSION)),
    ).toEqual({ literal: 0, missing: [] });
  });

  it("refuses a sequence runs-on instead of silently dropping the job", () => {
    // The spelling live in gco-infra/.github/workflows/runner-capacity-probe.yml today.
    const scan = jobRoutings("fixture.yml", {
      jobs: { probe: { "runs-on": ["self-hosted", "gco-ci-general"] } },
    });
    // Inverted: if the guard is deleted the job is dropped, routings and problems are
    // both empty, and BOTH assertions below fail.
    expect(scan.routings).toEqual([]);
    expect(scan.problems).toEqual([
      "fixture.yml#probe: runs-on is a sequence, not one of the two scalar routes; " +
        "a non-scalar runs-on is outside the runner-route contract and cannot be classified",
    ]);
  });

  it("refuses a runner-group mapping runs-on", () => {
    const scan = jobRoutings("fixture.yml", {
      jobs: {
        probe: { "runs-on": { group: "gco-fleet", labels: ["gco-ci-light"] } },
      },
    });
    expect(scan.routings).toEqual([]);
    expect(scan.problems).toEqual([
      "fixture.yml#probe: runs-on is a mapping, not one of the two scalar routes; " +
        "a non-scalar runs-on is outside the runner-route contract and cannot be classified",
    ]);
  });

  it("still skips reusable-caller jobs, which legitimately carry no runs-on", () => {
    const scan = jobRoutings("caller.yml", {
      jobs: {
        call: { uses: "owner/repo/.github/workflows/gco-ci.yml@v1" },
        direct: { "runs-on": "ubuntu-latest" },
      },
    });
    expect(scan.problems).toEqual([]);
    expect(scan.routings.map((routing) => routing.jobKey)).toEqual(["direct"]);
    expect(scan.routings[0]?.route).toBe("HOSTED");
  });

  it("a refused job reaches neither the fleet map nor the hosted set", () => {
    // The bug's consequence, asserted directly: an unclassified job used to be absent
    // from both sets AND from the problem list, so all three equality legs stayed green.
    const scan = jobRoutings("fixture.yml", {
      jobs: { probe: { "runs-on": ["self-hosted", "gco-ci-general"] } },
    });
    const fleet = scan.routings.filter(
      (routing) => routing.route && routing.route !== "HOSTED",
    );
    const hosted = scan.routings.filter(
      (routing) => routing.route === "HOSTED",
    );
    expect([fleet.length, hosted.length]).toEqual([0, 0]);
    expect(scan.problems).toHaveLength(1);
  });

  it("rejects the three retired per-class variables under either fallback", () => {
    for (const variable of RETIRED_VARIABLES) {
      for (const fallback of ["ubuntu-latest", "ubuntu-24.04-arm"]) {
        const runsOn = `\${{ vars.${variable} || '${fallback}' }}`;
        expect(routeForRunsOn(runsOn)).toBeUndefined();
        const problems = validateJobRouting(routing(runsOn)).join("\n");
        expect(problems).toContain(
          `uses legacy or unknown route variable ${variable}`,
        );
        expect(problems).toContain("must be the exact");
      }
    }
  });

  it("rejects an unknown route variable", () => {
    const problems = validateJobRouting(
      routing("${{ vars.GCO_RUNNER_FAST || 'ubuntu-24.04-arm' }}"),
    ).join("\n");
    expect(problems).toContain(
      "uses legacy or unknown route variable GCO_RUNNER_FAST",
    );
    expect(problems).toContain("must be the exact");
  });

  it("rejects caller-owned runner expressions and reusable inputs", () => {
    expect(
      validateJobRouting(
        routing("${{ inputs.runs-on || 'ubuntu-latest' }}"),
      ).join("\n"),
    ).toContain("caller-owned");
    const doc = {
      on: {
        workflow_call: { inputs: { "runner-label": { required: false } } },
      },
    };
    expect(
      reusableRunnerInputProblems("fixture.yml", doc).join("\n"),
    ).toContain("runner-label");
  });

  it("rejects a fleet job gone hosted and loss of a literal hosted exclusion", () => {
    expect(
      validateJobRouting(routing("ubuntu-latest"), "FLEET").join("\n"),
    ).toContain("expected FLEET, observed HOSTED");
    expect(
      validateJobRouting(routing(FLEET_EXPRESSION), "HOSTED").join("\n"),
    ).toContain("expected HOSTED, observed FLEET");
  });

  it("rejects a missing or x86 fallback and accepts both exact forms", () => {
    for (const runsOn of [
      "${{ vars.GCO_RUNNER }}",
      // The fleet is ARM64: an x86 fallback changes the architecture a job
      // runs on whenever the variable is cleared.
      "${{ vars.GCO_RUNNER || 'ubuntu-latest' }}",
      "${{ vars.GCO_RUNNER || 'ubuntu-24.04' }}",
      // A hosted ARM literal is not a route: hosted exclusions stay x86.
      "ubuntu-24.04-arm",
    ]) {
      expect(routeForRunsOn(runsOn)).toBeUndefined();
      expect(validateJobRouting(routing(runsOn)).join("\n")).toContain(
        "must be the exact",
      );
    }
    for (const runsOn of [FLEET_EXPRESSION, "ubuntu-latest", "ubuntu-slim"]) {
      expect(validateJobRouting(routing(runsOn))).toEqual([]);
    }
    expect(routeForRunsOn(FLEET_EXPRESSION)).toBe("FLEET");
    expect(routeForRunsOn("ubuntu-latest")).toBe("HOSTED");
    // The slim container runner is hosted: a write-scoped token on it never reaches the fleet.
    expect(routeForRunsOn("ubuntu-slim")).toBe("HOSTED");
    expect(validateTokenReach("slim", routeForRunsOn("ubuntu-slim"), { contents: "write" })).toEqual([]);
  });

  it("rejects runner arguments in callers without weakening exact secret/interface checks", () => {
    const audit = callerRunnerArgumentProblems("caller.yml", {
      jobs: {
        ci: {
          uses: "owner/repo/.github/workflows/gco-ci.yml@v1",
          with: {
            "runs-on": "${{ vars.GCO_RUNNER }}",
            "service-path": "frontend",
          },
          secrets: {
            PACKAGES_READ_TOKEN: "${{ secrets.PACKAGES_READ_TOKEN }}",
          },
        },
      },
    });
    expect(audit.callsSeen).toBe(1);
    expect(audit.problems).toEqual([
      "caller.yml#ci: passes forbidden runner-selection argument 'runs-on'",
    ]);
  });

  it("raw Eta caller audit rejects with.runs-on and accepts the clean counterpart", () => {
    const clean = [
      "<% if (it.enabled) { -%>",
      "jobs:",
      "  ci:",
      "    uses: galanov-and-co/gco-devkit/.github/workflows/gco-website-ci.yml@v1",
      "    with:",
      "      website-path: <%= it.componentPath %>",
      "    secrets:",
      "      PACKAGES_READ_TOKEN: ${{ secrets.PACKAGES_READ_TOKEN }}",
      "<% } -%>",
      "",
    ].join("\n");
    const forbidden = clean.replace(
      "      website-path: <%= it.componentPath %>",
      [
        "      runs-on: ${{ vars.GCO_RUNNER }}",
        "      website-path: <%= it.componentPath %>",
      ].join("\n"),
    );

    const cleanAudit = callerRunnerArgumentProblemsFromText(
      "clean.yml.eta",
      clean,
    );
    expect(cleanAudit.callsSeen).toBe(1);
    expect(cleanAudit.problems).toEqual([]);

    const forbiddenAudit = callerRunnerArgumentProblemsFromText(
      "forbidden.yml.eta",
      forbidden,
    );
    expect(forbiddenAudit.callsSeen).toBe(1);
    expect(forbiddenAudit.problems).toEqual([
      "forbidden.yml.eta#ci: passes forbidden runner-selection argument 'runs-on'",
    ]);
  });

  it("preserves the hosted-only write-scope boundary", () => {
    expect(
      de13WriteScopes({
        contents: "write",
        packages: "write",
        "pull-requests": "write",
      }).sort(),
    ).toEqual(["contents", "packages"]);
    // `issues: write` is a hosted-only write scope. The adoptable-SDK notifier consumes no
    // organisation secret at all, so this built-in scope is the ONLY thing routing it
    // hosted — drop it from the set and a job that can open, edit and close issues in
    // the calling repository becomes eligible for the self-hosted fleet.
    expect(de13WriteScopes({ issues: "write" })).toEqual(["issues"]);
    expect(
      validateTokenReach("expo-adoptable", "FLEET", {
        contents: "read",
        issues: "write",
      }).join("\n"),
    ).toContain("may reach a self-hosted runner");
    expect(
      validateTokenReach("expo-adoptable", "HOSTED", {
        contents: "read",
        issues: "write",
        actions: "read",
      }),
    ).toEqual([]);
    // `actions: read` is NOT a write scope and must not route a job hosted on its own.
    expect(de13WriteScopes({ actions: "read" })).toEqual([]);
    expect(
      validateTokenReach("publish", "FLEET", { packages: "write" }).join("\n"),
    ).toContain("may reach a self-hosted runner");
    expect(
      validateTokenReach("publish", "HOSTED", { packages: "write" }),
    ).toEqual([]);
    expect(
      validateTokenReach("secret-scan", "FLEET", {
        contents: "read",
        "pull-requests": "write",
      }),
    ).toEqual([]);
  });
});
