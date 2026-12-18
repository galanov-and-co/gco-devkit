/**
 * UNIT — gco-devkit's Release run publishes every released path FROM THAT
 * PATH'S RELEASE COMMIT, and Release runs never overlap (gco-devkit#600).
 *
 * WHY THIS FILE EXISTS. When two release pull requests merge seconds apart, the
 * Release run on the first merge commit finds BOTH merged release pull requests
 * in its release-please step and cuts both releases, each at its own release
 * commit. A publish job that checks out the run's own push SHA reads a
 * `package.json` that still holds the previous version and dies on
 * `409 Cannot publish over existing version`, and a second Release run racing
 * the first through release-please dies on `Label does not exist`, so nothing
 * publishes the new version.
 *
 * WHAT IS PINNED, and how.
 *   - The classify step's `run:` body is pulled out of `devkit-release.yml` by
 *     its `id: sort` and EXECUTED under `bash -e` in a real git fixture whose
 *     HEAD is not the release commit — exactly the run's situation. Nothing here
 *     restates the script, so a respelling that still reads files at the release
 *     commit stays green and one that reads the working tree goes red.
 *   - The wiring that carries the release commit from release-please to the
 *     publish checkout (job outputs, step env, matrix include, reusable inputs,
 *     checkout `with:`) is compared as WHOLE parsed objects.
 *   - The calibration block mutates in-memory copies of the real files and shows
 *     that each named row goes red on the mutation it exists to catch.
 *
 * WHY `.unit.test.ts`. Every assertion reads `DEVKIT_ROOT` or runs bash and git
 * in a tmpdir; nothing generates or installs a scaffold
 * (`devkit/how-to/update-acceptance-suite.md`). `harness/devkit-root.js` is
 * imported directly: the harness barrel installs process signal handlers.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const RELEASE = '.github/workflows/devkit-release.yml';
const PUBLISH_NPM = '.github/workflows/gco-publish-npm.yml';
const PUBLISH_DOCKER = '.github/workflows/gco-publish-docker.yml';
const PUBLISH_MANUAL = '.github/workflows/devkit-publish-manual.yml';

// ---------------------------------------------------------------------------
// YAML access
// ---------------------------------------------------------------------------

interface Step {
  id?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown> | null;
  env?: Record<string, unknown>;
}

interface Job {
  if?: string;
  needs?: unknown;
  outputs?: Record<string, unknown>;
  strategy?: unknown;
  uses?: string;
  with?: Record<string, unknown>;
  steps?: Step[];
}

interface Workflow {
  on?: unknown;
  concurrency?: unknown;
  jobs: Record<string, Job>;
}

function readDevkit(rel: string): string {
  return readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8');
}

function parseWorkflow(text: string, rel: string): Workflow {
  const doc = parseYaml(text) as Workflow | null;
  if (doc === null || typeof doc !== 'object' || typeof doc.jobs !== 'object') {
    throw new Error(`${rel} does not parse to a workflow with jobs`);
  }
  return doc;
}

function job(doc: Workflow, rel: string, jobId: string): Job {
  const j = doc.jobs[jobId];
  if (j === undefined) throw new Error(`${rel} has no job \`${jobId}\``);
  return j;
}

/** The one `actions/checkout` step of a job — throws unless there is exactly one. */
function checkoutStep(doc: Workflow, rel: string, jobId: string): Step {
  const steps = (job(doc, rel, jobId).steps ?? []).filter((s) =>
    (s.uses ?? '').startsWith('actions/checkout@'),
  );
  if (steps.length !== 1) {
    throw new Error(`${rel} job \`${jobId}\` has ${steps.length} checkout steps, expected 1`);
  }
  return steps[0]!;
}

/** Pull one step's `run:` body out of a workflow job, by the step's `id:`. */
function stepById(doc: Workflow, rel: string, jobId: string, stepId: string): Step {
  // Throw rather than soft-assert: this runs in `beforeAll`, and an empty script
  // would leave every behaviour row executing nothing — green, and proving nothing.
  const step = (job(doc, rel, jobId).steps ?? []).find((s) => s.id === stepId);
  if (step === undefined) throw new Error(`${rel} job \`${jobId}\` has no step \`${stepId}\``);
  return step;
}

function stepScript(doc: Workflow, rel: string, jobId: string, stepId: string): string {
  const run = stepById(doc, rel, jobId, stepId).run;
  if (typeof run !== 'string' || run.trim() === '') {
    throw new Error(`${rel} step \`${stepId}\` carries no \`run:\` body`);
  }
  return run;
}

function callInputs(doc: Workflow): Record<string, unknown> {
  const on = doc.on as { workflow_call?: { inputs?: Record<string, unknown> } } | undefined;
  return on?.workflow_call?.inputs ?? {};
}

function dispatchInputs(doc: Workflow): Record<string, unknown> {
  const on = doc.on as { workflow_dispatch?: { inputs?: Record<string, unknown> } } | undefined;
  return on?.workflow_dispatch?.inputs ?? {};
}

// ---------------------------------------------------------------------------
// Executing the classify step
// ---------------------------------------------------------------------------

interface StepResult {
  readonly exitCode: number;
  readonly outputs: Record<string, string>;
  readonly stdout: string;
}

/**
 * An environment with no user or system git config, so the fixture is the same everywhere. `maintenance.auto` is
 * off: from git 2.54 a commit starts a detached `git maintenance run --auto` whose repack writes into `.git/objects`
 * after the commit has returned, racing `afterAll`'s deletion of the work directory.
 */
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

/**
 * Execute a step's `run:` body the way the runner does — `bash -e`, with
 * `$GITHUB_OUTPUT` pointed at a real file so outputs are read back, not inferred.
 */
function runStepScript(script: string, env: Record<string, string>, cwd: string): StepResult {
  const outFile = path.join(workdir, `github_output_${Math.random().toString(36).slice(2)}`);
  writeFileSync(outFile, '');
  let exitCode = 0;
  let stdout = '';
  try {
    stdout = execFileSync('bash', ['-e', '-c', script], {
      cwd,
      encoding: 'utf-8',
      env: { ...process.env, ...GIT_ENV, ...env, GITHUB_OUTPUT: outFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const e = error as { status?: number; stdout?: string };
    // A spawn failure carries no numeric status: throw it, so a row asserting
    // `exitCode === 1` is never satisfied by bash not having run at all.
    if (typeof e.status !== 'number') throw error;
    exitCode = e.status;
    stdout = e.stdout ?? '';
  }
  const outputs: Record<string, string> = {};
  for (const line of readFileSync(outFile, 'utf-8').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return { exitCode, outputs, stdout };
}

/**
 * PATH that puts a `jq` behaving as jq 1.6 does first: under `-e`, blank input prints nothing
 * and exits 0, where jq 1.7 exits 4. jq 1.6 is what Ubuntu 22.04 ships and what the CI runners
 * ran when a `jq -e` guard let `''` through (gco-devkit#600). Every other call,
 * and every `-e` call with input, goes to the real jq.
 */
function makeJq16Shim(): Record<string, string> {
  const real = execFileSync('bash', ['-c', 'command -v jq'], { encoding: 'utf-8' }).trim();
  if (!path.isAbsolute(real)) throw new Error(`no jq on PATH (command -v jq printed ${JSON.stringify(real)})`);
  const dir = path.join(workdir, 'jq16-shim');
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, 'jq'),
    [
      '#!/usr/bin/env bash',
      'for a in "$@"; do',
      '  if [ "$a" = -e ]; then',
      '    in=$(cat)',
      '    [ -z "${in//[[:space:]]/}" ] && exit 0',
      `    printf '%s\\n' "$in" | ${JSON.stringify(real)} "$@"`,
      '    exit $?',
      '  fi',
      'done',
      `exec ${JSON.stringify(real)} "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { PATH: `${dir}${path.delimiter}${process.env['PATH'] ?? ''}` };
}

/** Workflow-command lines (`::error::`, `::warning::`) a step printed, in order. */
function annotations(r: StepResult): string[] {
  return r.stdout.split('\n').filter((l) => l.startsWith('::'));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', env: { ...process.env, ...GIT_ENV } }).trim();
}

function write(root: string, rel: string, content: string): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
}

const pkg = (name: string, version: string): string => JSON.stringify({ name, version }, null, 2);

/**
 * The run's situation, as a repository.
 *
 *   C1 — the run's push SHA, and the fixture's HEAD. create-gco-app `4.2.3`,
 *        openapi-toolkit `2.1.1`, and `packages/docs-only` still an npm package.
 *   C2 — a LATER commit, not checked out. create-gco-app `4.2.4`; two paths that
 *        exist only here (`packages/new-image` with a Dockerfile, `packages/new-lib`
 *        and `packages/space lib` with a package.json); `packages/docs-only` has lost
 *        its package.json.
 *
 * Classifying in the working tree gets every C2 path wrong in a different way.
 */
interface Fixture {
  readonly root: string;
  readonly c1: string;
  readonly c2: string;
}

function makeFixture(): Fixture {
  const root = mkdtempSync(path.join(workdir, 'repo-'));
  git(root, 'init', '-q', '-b', 'main');
  write(root, 'tools/create-gco-app/package.json', pkg('@galanov-and-co/create-gco-app', '4.2.3'));
  write(root, 'packages/openapi-toolkit/package.json', pkg('@galanov-and-co/openapi-toolkit', '2.1.1'));
  write(root, 'packages/docs-only/package.json', pkg('@galanov-and-co/docs-only', '1.0.0'));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'C1');
  const c1 = git(root, 'rev-parse', 'HEAD');

  write(root, 'tools/create-gco-app/package.json', pkg('@galanov-and-co/create-gco-app', '4.2.4'));
  write(root, 'packages/new-image/Dockerfile', 'FROM scratch\n');
  write(root, 'packages/new-image/version.txt', '1.0.0\n');
  write(root, 'packages/new-lib/package.json', pkg('@galanov-and-co/new-lib', '0.1.0'));
  rmSync(path.join(root, 'packages/docs-only/package.json'));
  write(root, 'packages/docs-only/README.md', 'docs\n');
  write(root, 'packages/space lib/package.json', pkg('@galanov-and-co/space-lib', '0.1.0'));
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'C2');
  const c2 = git(root, 'rev-parse', 'HEAD');

  git(root, 'checkout', '-q', '--detach', c1);
  return { root, c1, c2 };
}

interface Release {
  readonly path: string;
  readonly version: string;
  readonly sha?: string;
}

/**
 * `toJSON(steps.release.outputs)` in release-please-action's key shape
 * (`src/index.ts` `outputReleases`/`setPathOutput`, action SHA
 * 45996ed1f6d02564a971a2fa1b5860e934307cf7): every value is a string, and each
 * released path's keys are prefixed `<path>--`. A release without `sha` models an
 * output that never arrived.
 */
function releaseOutputs(releases: readonly Release[]): string {
  const out: Record<string, string> = {
    releases_created: 'true',
    paths_released: JSON.stringify(releases.map((r) => r.path)),
  };
  for (const r of releases) {
    const component = path.basename(r.path);
    const [major, minor, patch] = r.version.split('.');
    Object.assign(out, {
      [`${r.path}--release_created`]: 'true',
      [`${r.path}--path`]: r.path,
      [`${r.path}--version`]: r.version,
      [`${r.path}--major`]: major,
      [`${r.path}--minor`]: minor,
      [`${r.path}--patch`]: patch,
      [`${r.path}--tag_name`]: `${component}-v${r.version}`,
      [`${r.path}--name`]: `${component}: v${r.version}`,
      [`${r.path}--draft`]: 'false',
    });
    if (r.sha !== undefined) out[`${r.path}--sha`] = r.sha;
  }
  return JSON.stringify(out);
}

function classify(fx: Fixture, releases: readonly Release[], script = classifyScript): StepResult {
  return runStepScript(
    script,
    {
      PATHS_RELEASED: JSON.stringify(releases.map((r) => r.path)),
      RELEASE_OUTPUTS: releaseOutputs(releases),
    },
    fx.root,
  );
}

// ---------------------------------------------------------------------------

let workdir = '';
let releaseText = '';
let release: Workflow;
let classifyScript = '';
let fx: Fixture;
let jq16Env: Record<string, string> = {};
/** Each refusal row runs under both: the host's jq and one that fails open on blank input. */
const jqVariants = (): [string, Record<string, string>][] => [
  ['host jq', {}],
  ['jq-1.6 shim', jq16Env],
];

beforeAll(() => {
  workdir = mkdtempSync(path.join(tmpdir(), 'gco-release-publish-ref-'));
  releaseText = readDevkit(RELEASE);
  release = parseWorkflow(releaseText, RELEASE);
  classifyScript = stepScript(release, RELEASE, 'classify', 'sort');
  fx = makeFixture();
  jq16Env = makeJq16Shim();
});

afterAll(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
});

describe('classify — the workflow’s own step, executed at a HEAD that is not the release commit', () => {
  it('the fixture reproduces the run: HEAD is C1, where create-gco-app still reads 4.2.3', () => {
    expect(git(fx.root, 'rev-parse', 'HEAD')).toBe(fx.c1);
    const manifest = JSON.parse(
      readFileSync(path.join(fx.root, 'tools/create-gco-app/package.json'), 'utf-8'),
    ) as { version: string };
    expect(manifest.version).toBe('4.2.3');
  });

  it('pins each released path to its own release commit (run 36256523381’s two releases)', () => {
    const r = classify(fx, [
      { path: 'tools/create-gco-app', version: '4.2.4', sha: fx.c2 },
      { path: 'packages/openapi-toolkit', version: '2.1.1', sha: fx.c1 },
    ]);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['npm']).toBe(
      `[{"path":"tools/create-gco-app","ref":"${fx.c2}"},{"path":"packages/openapi-toolkit","ref":"${fx.c1}"}]`,
    );
    expect(r.outputs['docker']).toBe('[]');
    expect(annotations(r)).toEqual([]);
    expect(r.stdout.split('\n').filter((l) => l.includes(' → '))).toEqual([
      `tools/create-gco-app → create-gco-app-v4.2.4 @ ${fx.c2}`,
      `packages/openapi-toolkit → openapi-toolkit-v2.1.1 @ ${fx.c1}`,
    ]);
  });

  it('a Dockerfile path that exists only at its release commit lands in docker with that commit', () => {
    const r = classify(fx, [{ path: 'packages/new-image', version: '1.0.0', sha: fx.c2 }]);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['docker']).toBe(`[{"path":"packages/new-image","ref":"${fx.c2}"}]`);
    expect(r.outputs['npm']).toBe('[]');
  });

  it('an npm path that exists only at its release commit (absent at HEAD) is classified by the release commit', () => {
    const r = classify(fx, [{ path: 'packages/new-lib', version: '0.1.0', sha: fx.c2 }]);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['npm']).toBe(`[{"path":"packages/new-lib","ref":"${fx.c2}"}]`);
    expect(r.outputs['docker']).toBe('[]');
    expect(annotations(r)).toEqual([]);
  });

  it('a path containing a space is read, classified and emitted whole', () => {
    const r = classify(fx, [{ path: 'packages/space lib', version: '0.1.0', sha: fx.c2 }]);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['npm']).toBe(`[{"path":"packages/space lib","ref":"${fx.c2}"}]`);
    expect(r.outputs['docker']).toBe('[]');
    expect(annotations(r)).toEqual([]);
    expect(r.stdout.split('\n').filter((l) => l.includes(' → '))).toEqual([
      `packages/space lib → space lib-v0.1.0 @ ${fx.c2}`,
    ]);
  });

  it('a path with neither file AT ITS RELEASE COMMIT is skipped with a warning, even though HEAD has a package.json', () => {
    const r = classify(fx, [{ path: 'packages/docs-only', version: '1.0.1', sha: fx.c2 }]);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.outputs['npm']).toBe('[]');
    expect(r.outputs['docker']).toBe('[]');
    expect(annotations(r)).toEqual([
      `::warning::Released path 'packages/docs-only' has neither Dockerfile nor package.json at its release commit ${fx.c2} — no publish target; skipping`,
    ]);
  });

  it('REFUSES a released path whose --sha output is missing, and publishes no path of the run', () => {
    const r = classify(fx, [
      { path: 'tools/create-gco-app', version: '4.2.4' },
      { path: 'packages/openapi-toolkit', version: '2.1.1', sha: fx.c1 },
    ]);
    expect(r.exitCode, r.stdout).toBe(1);
    expect(r.outputs).toEqual({});
    expect(annotations(r)).toEqual([
      "::error::Released path 'tools/create-gco-app' has no usable release commit: release-please output 'tools/create-gco-app--sha' is missing or not a 40-hex commit SHA — refusing to publish it from any other commit",
      '::error::Refused 1 released path(s); nothing publishes from this run — see the Release workflow header for recovery',
    ]);
  });

  it('REFUSES a malformed --sha (short, upper-case, or carrying a newline)', () => {
    for (const sha of [fx.c2.slice(0, 7), fx.c2.toUpperCase(), `${fx.c2}\n::warning::x`]) {
      const r = classify(fx, [{ path: 'tools/create-gco-app', version: '4.2.4', sha }]);
      expect(r.exitCode, `${JSON.stringify(sha)}: ${r.stdout}`).toBe(1);
      expect(r.outputs).toEqual({});
      expect(annotations(r)).toEqual([
        "::error::Released path 'tools/create-gco-app' has no usable release commit: release-please output 'tools/create-gco-app--sha' is missing or not a 40-hex commit SHA — refusing to publish it from any other commit",
        '::error::Refused 1 released path(s); nothing publishes from this run — see the Release workflow header for recovery',
      ]);
    }
  });

  it('REFUSES a well-formed --sha that is not a commit in the clone', () => {
    const absent = '0123456789abcdef0123456789abcdef01234567';
    const r = classify(fx, [{ path: 'tools/create-gco-app', version: '4.2.4', sha: absent }]);
    expect(r.exitCode, r.stdout).toBe(1);
    expect(r.outputs).toEqual({});
    expect(annotations(r)).toEqual([
      `::error::Release commit ${absent} of 'tools/create-gco-app' is not a commit in this clone — refusing to publish (re-running this job fetches again)`,
      '::error::Refused 1 released path(s); nothing publishes from this run — see the Release workflow header for recovery',
    ]);
  });

  it('REFUSES when releases were created but paths_released is not a non-empty array of non-empty paths', () => {
    // `releases_created == 'true'` is what lets classify run at all, so an empty or
    // unreadable path list here is a lost release, never "nothing to publish".
    const outputs = releaseOutputs([{ path: 'tools/create-gco-app', version: '4.2.4', sha: fx.c2 }]);
    expect((JSON.parse(outputs) as Record<string, string>)['releases_created']).toBe('true');
    for (const [jq, jqEnv] of jqVariants()) {
      for (const value of [
        '[""]',
        '["",""]',
        '[]',
        '',
        ' \n',
        'null',
        'not json',
        '[] ["tools/create-gco-app"]',
        '["tools/create-gco-app"] []',
      ]) {
        const label = `${jq} ${JSON.stringify(value)}`;
        const r = runStepScript(classifyScript, { ...jqEnv, PATHS_RELEASED: value, RELEASE_OUTPUTS: outputs }, fx.root);
        expect(r.exitCode, `${label}: ${r.stdout}`).toBe(1);
        expect(r.outputs, label).toEqual({});
        expect(annotations(r), label).toEqual([
          '::error::releases_created is true but paths_released is not a non-empty array of non-empty paths — refusing',
        ]);
      }
    }
  });

  it('REFUSES when release-please’s outputs never reached classify as a JSON object', () => {
    for (const [jq, jqEnv] of jqVariants()) {
      for (const value of ['', ' \n', 'null', '[]', 'not json', '{} {}', '[] {}']) {
        const label = `${jq} ${JSON.stringify(value)}`;
        const r = runStepScript(
          classifyScript,
          { ...jqEnv, PATHS_RELEASED: '["tools/create-gco-app"]', RELEASE_OUTPUTS: value },
          fx.root,
        );
        expect(r.exitCode, `${label}: ${r.stdout}`).toBe(1);
        expect(r.outputs, label).toEqual({});
        expect(annotations(r), label).toEqual([
          "::error::release-please's outputs did not reach classify as a JSON object — refusing to publish anything",
        ]);
      }
    }
  });
});

describe('wiring — the release commit reaches every publish checkout (whole parsed objects)', () => {
  it('release-please exposes all of its outputs as one JSON object beside the two it always had', () => {
    expect(job(release, RELEASE, 'release-please').outputs).toEqual({
      releases_created: '${{ steps.release.outputs.releases_created }}',
      paths_released: '${{ steps.release.outputs.paths_released }}',
      release_outputs: '${{ toJSON(steps.release.outputs) }}',
    });
  });

  it('classify receives both through its step env', () => {
    expect(stepById(release, RELEASE, 'classify', 'sort').env).toEqual({
      PATHS_RELEASED: '${{ needs.release-please.outputs.paths_released }}',
      RELEASE_OUTPUTS: '${{ needs.release-please.outputs.release_outputs }}',
    });
  });

  it('classify checks out full history, so a release commit that is not HEAD is in the clone', () => {
    expect(checkoutStep(release, RELEASE, 'classify').with).toEqual({ 'fetch-depth': 0 });
  });

  it.each([
    ['publish-npm', 'npm', './.github/workflows/gco-publish-npm.yml'],
    ['publish-docker', 'docker', './.github/workflows/gco-publish-docker.yml'],
  ])('%s fans out over classify’s {path, ref} entries and passes both', (jobId, kind, uses) => {
    const j = job(release, RELEASE, jobId);
    expect(j.needs).toBe('classify');
    expect(j.uses).toBe(uses);
    expect(j.strategy).toEqual({
      'fail-fast': false,
      matrix: { include: `\${{ fromJSON(needs.classify.outputs.${kind}) }}` },
    });
    expect(j.with).toEqual({ path: '${{ matrix.path }}', ref: '${{ matrix.ref }}' });
  });

  it.each([PUBLISH_NPM, PUBLISH_DOCKER])('%s declares an optional `ref` and checks it out', (rel) => {
    const doc = parseWorkflow(readDevkit(rel), rel);
    expect(callInputs(doc)['ref']).toEqual({
      description: expect.any(String) as string,
      type: 'string',
      required: false,
      default: '',
    });
    expect(checkoutStep(doc, rel, 'publish').with).toEqual({ ref: '${{ inputs.ref }}' });
  });

  it('the Docker image’s revision label names the commit it was built from', () => {
    const doc = parseWorkflow(readDevkit(PUBLISH_DOCKER), PUBLISH_DOCKER);
    // The build runs inside the publish-image composite, which hands `labels` to each
    // platform's docker/build-push-action unchanged.
    const build = (job(doc, PUBLISH_DOCKER, 'publish').steps ?? []).find((s) =>
      (s.uses ?? '').startsWith('galanov-and-co/gco-devkit/.github/actions/publish-image@'),
    );
    const labels = build?.with?.['labels'];
    expect(typeof labels).toBe('string');
    expect((labels as string).split('\n').filter((l) => l.startsWith('org.opencontainers.image.revision='))).toEqual([
      'org.opencontainers.image.revision=${{ inputs.ref || github.sha }}',
    ]);
  });

  it('devkit-publish-manual passes an optional `ref` through to the npm reusable', () => {
    const doc = parseWorkflow(readDevkit(PUBLISH_MANUAL), PUBLISH_MANUAL);
    expect(dispatchInputs(doc)['ref']).toEqual({
      description: expect.any(String) as string,
      type: 'string',
      required: false,
      default: '',
    });
    expect(job(doc, PUBLISH_MANUAL, 'publish').with).toEqual({
      path: '${{ inputs.path }}',
      ref: '${{ inputs.ref }}',
    });
  });
});

describe('Release runs — serialized, re-triggerable, and only ever from main', () => {
  it('declares one workflow-level group that never cancels a run in progress', () => {
    expect(release.concurrency).toEqual({ group: 'devkit-release', 'cancel-in-progress': false });
  });

  it('runs on a push to main and on a manual dispatch, never on a schedule', () => {
    expect(release.on).toEqual({
      push: { branches: ['main'] },
      workflow_dispatch: {},
    });
  });

  // Every job here runs on the built-in token, since a public repository holds no stored key. A release PR written with
  // that token would start no checks, so the release PRs are opened and refreshed from outside this repository, and
  // every run here only cuts and publishes.
  it('never opens or updates a release PR, on any event', () => {
    const step = (job(release, RELEASE, 'release-please').steps ?? []).find((s) => s.id === 'release');
    expect(step?.with?.['skip-github-pull-request']).toBe(true);
  });

  it('cuts releases with the built-in token alone: no stored secret, no App token, no environment', () => {
    const rp = job(release, RELEASE, 'release-please');
    expect((rp.steps ?? []).map((s) => s.uses ?? s.run)).toEqual(['googleapis/release-please-action@v5']);
    expect((rp.steps ?? [])[0]?.with?.['token']).toBe('${{ github.token }}');
    expect((rp as { environment?: unknown }).environment).toBeUndefined();
    // Write on the tag and the GitHub release, and on the merged release PR's `autorelease:` labels.
    expect((rp as { permissions?: unknown }).permissions).toEqual({
      contents: 'write',
      issues: 'write',
      'pull-requests': 'write',
    });
    expect((release as { permissions?: unknown }).permissions).toEqual({ contents: 'read', packages: 'write' });
    expect(releaseText).not.toMatch(/secrets\.(?!GITHUB_TOKEN\b)|vars\.GCO_APP_ID|create-github-app-token/);
  });

  it('publishes with the built-in token: devkit hands the publish reusables no secret', () => {
    for (const name of ['publish-npm', 'publish-docker']) {
      expect((job(release, RELEASE, name) as { secrets?: unknown }).secrets, name).toBeUndefined();
    }
    const manual = parseWorkflow(readDevkit(PUBLISH_MANUAL), PUBLISH_MANUAL);
    expect((job(manual, PUBLISH_MANUAL, 'publish') as { secrets?: unknown }).secrets).toBeUndefined();
  });

  it('release-please runs only at refs/heads/main, and every later job needs it', () => {
    expect(job(release, RELEASE, 'release-please').if).toBe("${{ github.ref == 'refs/heads/main' }}");
    expect(job(release, RELEASE, 'classify').needs).toBe('release-please');
    expect(job(release, RELEASE, 'publish-npm').needs).toBe('classify');
    expect(job(release, RELEASE, 'publish-docker').needs).toBe('classify');
  });
});

describe('calibration — each row above goes red on the mutation it exists to catch', () => {
  /** Remove every line equal to `line` (trimmed), asserting exactly `count` went. */
  function dropLine(text: string, line: string, count = 1): string {
    const lines = text.split('\n');
    const kept = lines.filter((l) => l.trim() !== line);
    expect(lines.length - kept.length, `expected to drop ${count} × ${line}`).toBe(count);
    return kept.join('\n');
  }

  it.each([PUBLISH_NPM, PUBLISH_DOCKER])('%s: deleting the checkout `ref:` line reddens its checkout row', (rel) => {
    const mutated = parseWorkflow(dropLine(readDevkit(rel), 'ref: ${{ inputs.ref }}'), rel);
    expect(checkoutStep(mutated, rel, 'publish').with).not.toEqual({ ref: '${{ inputs.ref }}' });
  });

  it('devkit-release.yml: deleting `fetch-depth: 0` reddens the classify-checkout row', () => {
    const mutated = parseWorkflow(dropLine(releaseText, 'fetch-depth: 0'), RELEASE);
    expect(checkoutStep(mutated, RELEASE, 'classify').with).not.toEqual({ 'fetch-depth': 0 });
  });

  it('devkit-release.yml: deleting the release-please `if:` reddens the main-guard row', () => {
    const mutated = parseWorkflow(dropLine(releaseText, "if: ${{ github.ref == 'refs/heads/main' }}"), RELEASE);
    expect(job(mutated, RELEASE, 'release-please').if).not.toBe("${{ github.ref == 'refs/heads/main' }}");
  });

  it('the jq-1.6 shim fails open exactly where the runner’s jq did, and passes everything else through', () => {
    const run = (input: string, expr: string, flag: string): number => {
      try {
        execFileSync('bash', ['-c', `jq ${flag} '${expr}' <<<"$IN" >/dev/null 2>&1`], {
          env: { ...process.env, ...jq16Env, IN: input },
          stdio: 'ignore',
        });
        return 0;
      } catch (error) {
        return (error as { status: number }).status;
      }
    };
    // The fail-open the shim exists to model: blank input under -e is a pass.
    expect(run('', 'type == "object"', '-e')).toBe(0);
    expect(run(' \n', 'type == "object"', '-e')).toBe(0);
    // Input still reaches the real jq, so a wrong type is still a failure under -e.
    expect(run('[]', 'type == "object"', '-e')).toBe(1);
    expect(run('{}', 'type == "object"', '-e')).toBe(0);
    // Without -e the shim is transparent: an unparseable input still errors.
    expect(run('not json', '.', '-r')).not.toBe(0);
  });

  it('guarding on `jq -e`’s exit status instead of its printed verdict reddens the jq-1.6 refusal rows', () => {
    // The e9b24e1 guards, which CI's jq let `''` through.
    const verdicts = [...classifyScript.matchAll(/^v=\$\(jq -r '(.*?)' <<<"\$(\w+)" 2>\/dev\/null\) \|\| v=$/gm)];
    expect(verdicts.map((m) => m[2])).toEqual(['RELEASE_OUTPUTS', 'PATHS_RELEASED']);
    const exitStatus = classifyScript
      .replace(/^v=\$\(jq -r 'if (.*?) then "ok" else "no" end' <<<"\$(\w+)" 2>\/dev\/null\) \|\| v=\nif \[ "\$v" != ok \]; then$/gm,
        'if ! jq -e \'$1\' <<<"$$$2" >/dev/null 2>&1; then');
    expect(exitStatus).not.toContain('v=$(jq');

    const outputs = releaseOutputs([{ path: 'tools/create-gco-app', version: '4.2.4', sha: fx.c2 }]);
    const paths = runStepScript(exitStatus, { ...jq16Env, PATHS_RELEASED: '', RELEASE_OUTPUTS: outputs }, fx.root);
    expect(paths.exitCode).toBe(0);
    expect(paths.outputs).toEqual({ npm: '[]', docker: '[]' });

    const object = runStepScript(exitStatus, { ...jq16Env, PATHS_RELEASED: '["tools/create-gco-app"]', RELEASE_OUTPUTS: '' }, fx.root);
    expect(annotations(object)).not.toContain(
      "::error::release-please's outputs did not reach classify as a JSON object — refusing to publish anything",
    );
  });

  it('a verdict read from the first document only reddens the multi-document refusal rows', () => {
    const firstOnly = classifyScript.replace(/ 2>\/dev\/null\) \|\| v=$/gm, ' 2>/dev/null | head -n1) || v=');
    expect(firstOnly.match(/\| head -n1\) \|\| v=$/gm)).toHaveLength(2);
    const outputs = releaseOutputs([{ path: 'tools/create-gco-app', version: '4.2.4', sha: fx.c2 }]);

    const paths = runStepScript(
      firstOnly,
      { PATHS_RELEASED: '["tools/create-gco-app"] []', RELEASE_OUTPUTS: outputs },
      fx.root,
    );
    expect(paths.exitCode).toBe(0);
    expect(paths.outputs['npm']).toBe(`[{"path":"tools/create-gco-app","ref":"${fx.c2}"}]`);

    const object = runStepScript(
      firstOnly,
      { PATHS_RELEASED: '["tools/create-gco-app"]', RELEASE_OUTPUTS: '{} {}' },
      fx.root,
    );
    expect(annotations(object)).not.toContain(
      "::error::release-please's outputs did not reach classify as a JSON object — refusing to publish anything",
    );
  });

  it('classify reading the WORKING TREE instead of the release commit reddens the absent-at-HEAD rows', () => {
    const reads = [...classifyScript.matchAll(/git cat-file -e "\$sha:\$p\/(Dockerfile|package\.json)"/g)];
    expect(reads.map((m) => m[1])).toEqual(['Dockerfile', 'package.json']);
    const workingTree = classifyScript.replace(
      /git cat-file -e "\$sha:\$p\/(Dockerfile|package\.json)"/g,
      '[ -f "$p/$1" ]',
    );

    const lib = classify(fx, [{ path: 'packages/new-lib', version: '0.1.0', sha: fx.c2 }], workingTree);
    expect(lib.outputs['npm']).not.toBe(`[{"path":"packages/new-lib","ref":"${fx.c2}"}]`);

    const docs = classify(fx, [{ path: 'packages/docs-only', version: '1.0.1', sha: fx.c2 }], workingTree);
    expect(docs.outputs['npm']).not.toBe('[]');
  });
});
