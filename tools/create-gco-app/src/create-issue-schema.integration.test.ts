/**
 * Step 12 of `createProject` — the `issues schema apply` preview (plan phase 7, step 7.6).
 *
 * WHY THIS FILE EXISTS. Step 12 is gated on `git`, and every other scaffold in this
 * repository's tests runs `--no-git`. So until this file, nothing reached the call at all:
 * the line could be deleted and every gate would stay green (gco-devkit#454). The unit test
 * beside the module proves what `applyIssueSchema` DOES; this one proves `createProject`
 * still CALLS it, and with what.
 *
 * The runner is injected, so no `gh` and no `pnpm exec issues` is invoked — but `git init`
 * and the initial commit are real, against a throwaway directory under the OS temp dir.
 */

import { rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createProject } from './create.js';
import { FALLBACK, type CommandOutcome, type CommandRunner } from './scaffold/apply-issue-schema.js';

const execFileAsync = promisify(execFile);

// Isolation: createProject seeds the wiki when a checkout is reachable, and the
// GCO_WIKI_PATH fallback would point at the developer's REAL corpus. `seedWiki: false`
// covers it, and unsetting the variable covers the walk-up as well.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function makeTargetDir(): string {
  return path.join(tmpdir(), `cga-schema-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

interface Invocation {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
}

/** A `gh auth status` carrying every scope the retired escalation looked for. */
const AUTH_WITH_EVERY_SCOPE =
  "github.com\n  ✓ Logged in to github.com account someone (keyring)\n" +
  "  - Token scopes: 'admin:org', 'gist', 'project', 'repo', 'workflow'\n";

function stubRunner(outcomes: Record<string, CommandOutcome>): {
  run: CommandRunner;
  calls: Invocation[];
} {
  const calls: Invocation[] = [];
  const run: CommandRunner = (file, args, cwd) => {
    calls.push({ file, args, cwd });
    const outcome = outcomes[file];
    if (outcome === undefined) throw new Error(`no stubbed outcome for ${file}`);
    return Promise.resolve(outcome);
  };
  return { run, calls };
}

async function scaffoldWithGit(run: CommandRunner) {
  const targetDir = makeTargetDir();
  tempDirs.push(targetDir);
  const result = await createProject({
    projectName: 'schema-probe',
    org: 'test-org',
    domain: 'schema-probe.dev',
    targetDir,
    components: { worker: ['api'] },
    databases: {},
    install: false,
    git: true,
    seedWiki: false,
    runIssueSchemaCommand: run,
  });
  return { targetDir, result };
}

describe('createProject — step 12, the issue-schema preview', () => {
  it('reaches the step on a `git: true` scaffold and never passes --apply', async () => {
    const { run, calls } = stubRunner({
      gh: { exitCode: 0, output: AUTH_WITH_EVERY_SCOPE },
      pnpm: { exitCode: 0, output: 'issues schema apply: dry run\n' },
    });

    const { targetDir, result } = await scaffoldWithGit(run);

    // (a) the step ran at all — this is the assertion gco-devkit#454 was about.
    expect(
      calls.map((call) => `${call.file} ${call.args.join(' ')}`),
      'createProject did not reach applyIssueSchema on a git scaffold',
    ).toEqual(['gh auth status', 'pnpm exec issues schema apply']);

    // (b) gco-devkit#444: the most privileged login GitHub can report still gets a dry run,
    // because `schema apply --apply` writes to the organization and every OTHER repository
    // in it, and cannot touch this one — it does not exist on GitHub yet.
    expect(
      calls.some((call) => call.args.includes('--apply')),
      'the scaffolder escalated to an organization-wide write on the operator credential',
    ).toBe(false);

    // (c) it ran against the scaffolded tree, not the developer's cwd.
    expect(calls.every((call) => call.cwd === targetDir)).toBe(true);

    // (d) the outcome reaches the caller, which is what the CLI prints.
    expect(result.issueSchema).toBeDefined();
    expect(result.issueSchema).toMatchObject({ ran: true, ok: true });
    expect(result.issueSchema?.message).toContain(FALLBACK);

    // The tree really became a repository, so the `git` gate was satisfied for real.
    const { stdout } = await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: targetDir,
    });
    expect(stdout.trim()).toBe('true');
  }, 120_000);

  it('surfaces a failed preview to the caller instead of throwing', async () => {
    const { run } = stubRunner({
      gh: { exitCode: 0, output: AUTH_WITH_EVERY_SCOPE },
      pnpm: { exitCode: 1, output: 'label_missing: acme/thing label `needs-triage`\n' },
    });

    const { result } = await scaffoldWithGit(run);

    // A scaffold that wrote the whole tree must not abort on this step.
    expect(result.issueSchema).toMatchObject({ ran: true, ok: false });
    expect(result.issueSchema?.message).toContain('label_missing');
    expect(result.issueSchema?.message).toContain(FALLBACK);
  }, 120_000);

  it('leaves the step unrun, and reports nothing, on a --no-git scaffold', async () => {
    const { run, calls } = stubRunner({});
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);

    const result = await createProject({
      projectName: 'schema-probe-nogit',
      org: 'test-org',
      domain: 'schema-probe-nogit.dev',
      targetDir,
      components: { worker: ['api'] },
      databases: {},
      install: false,
      git: false,
      seedWiki: false,
      runIssueSchemaCommand: run,
    });

    expect(calls).toHaveLength(0);
    expect(result.issueSchema).toBeUndefined();
  }, 120_000);
});
