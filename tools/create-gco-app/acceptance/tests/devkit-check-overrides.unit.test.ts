/**
 * UNIT — `gco-check-overrides.yml` opens its pull request with the org bot App's token, and the job holding that
 * token runs no dependency code and takes nothing from the first job but the files `--apply` edits (gco-devkit#1468).
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal handlers.
 */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mapsPackagesEnv } from '../harness/ci-secrets.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  readonly id?: string;
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Readonly<Record<string, unknown>>;
  readonly 'continue-on-error'?: unknown;
}

interface Job {
  readonly needs?: string;
  readonly if?: string;
  readonly permissions?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly 'runs-on'?: string;
  readonly steps: readonly Step[];
}

interface Workflow {
  readonly permissions?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly jobs: Readonly<Record<string, Job>>;
}

interface GuardModule {
  readonly ALLOWED_PATHS: readonly string[];
  readonly applyOverrideChange: (
    artifactDir: string,
    workspace: string,
  ) => Promise<readonly string[]>;
}

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-check-overrides.yml');
const GUARD = path.join(
  DEVKIT_ROOT,
  '.github/actions/apply-override-change/apply-override-change.mjs',
);
const FLOOR_GUARD = path.join(
  DEVKIT_ROOT,
  '.github/actions/require-override-checker/require-override-checker.mjs',
);
const KEY_SECRET = 'GH__CI__ORG_BOT_PRIVATE_KEY';

const loadWorkflow = async (): Promise<{ text: string; workflow: Workflow }> => {
  const text = await readFile(WORKFLOW, 'utf8');
  return { text, workflow: parseYaml(text) as Workflow };
};
const loadGuard = async (): Promise<GuardModule> =>
  (await import(pathToFileURL(GUARD).href)) as GuardModule;

describe('gco-check-overrides.yml — the App key stays away from dependency code', () => {
  it('gives both jobs a read-only built-in token', async () => {
    const { workflow } = await loadWorkflow();
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs)) expect(job.permissions).toBeUndefined();
  });

  // Portfolio Secrets §4 maps the packages token once, at workflow level. Only the job that installs needs it.
  it('maps only the packages token at workflow level and blanks it in the job holding the App token', async () => {
    const { text, workflow } = await loadWorkflow();
    expect(mapsPackagesEnv(text)).toBe(true);
    expect(Object.keys(workflow.env ?? {})).toEqual(['GH_PACKAGES_TOKEN']);
    expect(workflow.jobs['check-overrides']?.env).toBeUndefined();
    expect(workflow.jobs['open-pr']?.env).toEqual({ GH_PACKAGES_TOKEN: '' });
  });

  it('runs the check read-only, without the App key', async () => {
    const { workflow } = await loadWorkflow();
    const job = workflow.jobs['check-overrides'];
    expect(JSON.stringify(job)).not.toContain(KEY_SECRET);
  });

  it('keeps both jobs on the literal hosted route, because callers use secrets: inherit', async () => {
    const { workflow } = await loadWorkflow();
    expect(Object.keys(workflow.jobs).sort()).toEqual(['check-overrides', 'open-pr']);
    for (const job of Object.values(workflow.jobs)) expect(job['runs-on']).toBe('ubuntu-latest');
  });

  it('opens the pull request only when the check found something stale', async () => {
    const { workflow } = await loadWorkflow();
    const job = workflow.jobs['open-pr'];
    expect(job?.needs).toBe('check-overrides');
    expect(job?.if).toBe("needs.check-overrides.outputs.stale == 'true'");
  });

  it("installs and runs nothing from the consumer's tree in the job holding the token", async () => {
    const { workflow } = await loadWorkflow();
    const steps = workflow.jobs['open-pr']?.steps ?? [];
    const runs = steps.flatMap((step) => (step.run ? [step.run] : []));
    expect(runs.join('\n')).not.toMatch(/\b(pnpm|npm|npx|yarn|corepack)\b/);
    expect(steps.some((step) => step.uses?.includes('setup-node-pnpm'))).toBe(false);
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['persist-credentials']).toBe(false);
  });

  it('mints for this repository alone, with the two named permissions, and has no fallback', async () => {
    const { workflow } = await loadWorkflow();
    const steps = workflow.jobs['open-pr']?.steps ?? [];
    const mint = steps.find((step) => step.uses?.startsWith('actions/create-github-app-token@'));
    expect(mint?.uses).toBe(
      'actions/create-github-app-token@64ab729a6294000f5aa4a4bc0b73d1f32bc45510',
    );
    // `owner` without `repositories` would widen the token to every repository of the installation.
    expect(mint?.with).toEqual({
      'app-id': '${{ vars.GCO_APP_ID }}',
      'private-key': `\${{ secrets.${KEY_SECRET} }}`,
      'permission-contents': 'write',
      'permission-pull-requests': 'write',
    });
    expect(steps.filter((step) => step['continue-on-error'] !== undefined)).toEqual([]);

    const create = steps.find((step) => step.uses?.startsWith('peter-evans/create-pull-request@'));
    expect(create?.with?.['token']).toBe('${{ steps.app-token.outputs.token }}');
    expect(create?.with?.['branch']).toBe('stale-overrides/remove');
    expect(
      String(create?.with?.['labels'])
        .split(/[\s,]+/)
        .filter(Boolean)
        .sort(),
    ).toEqual(['bot', 'dependencies']);
  });

  // The pinned action runs `git add -- <paths>` and ignores its exit code. One listed path the repository lacks makes
  // git add nothing, so a static list naming frontend/pnpm-lock.yaml would open no pull request in a repository without it.
  it('commits exactly the paths the guard applied', async () => {
    const { workflow } = await loadWorkflow();
    const steps = workflow.jobs['open-pr']?.steps ?? [];
    const create = steps.find((step) => step.uses?.startsWith('peter-evans/create-pull-request@'));
    expect(create?.uses).toBe(
      'peter-evans/create-pull-request@3ffccacd46053766916f087ce41d627c0b8cf2d1',
    );
    expect(steps.some((step) => step.id === 'apply')).toBe(true);
    expect(create?.with?.['add-paths']).toBe('${{ steps.apply.outputs.paths }}');
  });

  it('uploads only the allowed paths, for one day', async () => {
    const { workflow } = await loadWorkflow();
    const { ALLOWED_PATHS } = await loadGuard();
    const upload = workflow.jobs['check-overrides']?.steps.find((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(String(upload?.with?.['path']).split('\n').filter(Boolean).sort()).toEqual(
      [...ALLOWED_PATHS].sort(),
    );
    expect(upload?.with?.['retention-days']).toBe(1);
  });
});

describe('require-override-checker — a checker with the false-STALE peer probe removes nothing', () => {
  let workspace: string;

  const lockChecker = async (version: string): Promise<void> => {
    const directory = path.join(workspace, 'node_modules/@galanov-and-co/check-stale-overrides');
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ version }));
  };
  const loadFloorGuard = async (): Promise<{
    readonly requireOverrideChecker: (workspace: string) => Promise<string>;
  }> =>
    (await import(pathToFileURL(FLOOR_GUARD).href)) as {
      readonly requireOverrideChecker: (workspace: string) => Promise<string>;
    };

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'require-override-checker-'));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('runs after the check and before --apply, only when something is stale, and cannot be skipped', async () => {
    const { workflow } = await loadWorkflow();
    const steps = workflow.jobs['check-overrides']?.steps ?? [];
    const guard = steps.findIndex((step) => step.uses?.includes('require-override-checker'));
    const check = steps.findIndex((step) => step.id === 'check');
    const apply = steps.findIndex((step) => step.run?.includes('--apply'));
    expect(guard).toBeGreaterThan(check);
    expect(guard).toBeLessThan(apply);
    expect(steps[guard]?.if).toBe("steps.check.outputs.stale == 'true'");
    expect(steps[guard]?.['continue-on-error']).toBeUndefined();
  });

  it.each(['3.0.2', '3.0.10', '3.1.0', '4.0.0'])('accepts %s', async (version) => {
    const { requireOverrideChecker } = await loadFloorGuard();
    await lockChecker(version);
    await expect(requireOverrideChecker(workspace)).resolves.toBe(version);
  });

  it.each(['3.0.1', '3.0.0', '2.9.9', '3.0.2-rc.1', 'latest'])('refuses %s', async (version) => {
    const { requireOverrideChecker } = await loadFloorGuard();
    await lockChecker(version);
    await expect(requireOverrideChecker(workspace)).rejects.toThrow(/3\.0\.2/);
  });

  it('refuses when the installed version cannot be read', async () => {
    const { requireOverrideChecker } = await loadFloorGuard();
    await expect(requireOverrideChecker(workspace)).rejects.toThrow(/3\.0\.2/);
  });
});

describe('apply-override-change — the artifact is untrusted data', () => {
  let root: string;
  let artifact: string;
  let workspace: string;

  const put = async (base: string, relative: string, content: string): Promise<void> => {
    await mkdir(path.dirname(path.join(base, relative)), { recursive: true });
    await writeFile(path.join(base, relative), content);
  };

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'apply-override-change-'));
    artifact = path.join(root, 'artifact');
    workspace = path.join(root, 'workspace');
    await mkdir(artifact);
    await put(workspace, 'pnpm-workspace.yaml', 'old\n');
    await put(workspace, 'pnpm-lock.yaml', 'old\n');
    await put(workspace, 'frontend/pnpm-lock.yaml', 'old\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('allows exactly the files --apply edits', async () => {
    const { ALLOWED_PATHS } = await loadGuard();
    expect([...ALLOWED_PATHS].sort()).toEqual([
      'frontend/pnpm-lock.yaml',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
    ]);
  });

  it('copies an allowed change into the workspace', async () => {
    const { applyOverrideChange } = await loadGuard();
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await put(artifact, 'pnpm-lock.yaml', 'new lock\n');
    expect([...(await applyOverrideChange(artifact, workspace))].sort()).toEqual([
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
    ]);
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe('new\n');
    expect(await readFile(path.join(workspace, 'pnpm-lock.yaml'), 'utf8')).toBe('new lock\n');
    expect(await readFile(path.join(workspace, 'frontend/pnpm-lock.yaml'), 'utf8')).toBe('old\n');
  });

  it.each([
    'package.json',
    '.github/workflows/ci.yml',
    'frontend/pnpm-workspace.yaml',
    'nested/pnpm-lock.yaml',
    '.npmrc',
  ])('refuses %s and writes nothing', async (outside) => {
    const { applyOverrideChange } = await loadGuard();
    // The checkout holds the file too, so only the allowlist can refuse it.
    await put(workspace, outside, 'old\n');
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await put(artifact, outside, 'evil\n');
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('outside the allowlist');
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe('old\n');
    expect(await readFile(path.join(workspace, outside), 'utf8')).toBe('old\n');
  });

  it('refuses a symlink in the artifact, even at an allowed path', async () => {
    const { applyOverrideChange } = await loadGuard();
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await symlink('/etc/hosts', path.join(artifact, 'pnpm-lock.yaml'));
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-lock.yaml');
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe('old\n');
  });

  it('refuses a directory symlink in the artifact', async () => {
    const { applyOverrideChange } = await loadGuard();
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await symlink(workspace, path.join(artifact, 'frontend'));
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('frontend');
  });

  it('refuses a target the checkout does not already track as a regular file', async () => {
    const { applyOverrideChange } = await loadGuard();
    await rm(path.join(workspace, 'frontend'), { recursive: true });
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await put(artifact, 'frontend/pnpm-lock.yaml', 'new\n');
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow(
      'frontend/pnpm-lock.yaml',
    );
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe('old\n');
  });

  it('refuses a target reached through a symlinked directory in the checkout', async () => {
    const { applyOverrideChange } = await loadGuard();
    const elsewhere = path.join(root, 'elsewhere');
    await put(elsewhere, 'pnpm-lock.yaml', 'untouched\n');
    await rm(path.join(workspace, 'frontend'), { recursive: true });
    await symlink(elsewhere, path.join(workspace, 'frontend'));
    await put(artifact, 'pnpm-workspace.yaml', 'new\n');
    await put(artifact, 'frontend/pnpm-lock.yaml', 'evil\n');
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow(
      'frontend/pnpm-lock.yaml',
    );
    expect(await readFile(path.join(elsewhere, 'pnpm-lock.yaml'), 'utf8')).toBe('untouched\n');
  });

  it('refuses an artifact without the workspace file, because --apply always edits it', async () => {
    const { applyOverrideChange } = await loadGuard();
    await put(artifact, 'pnpm-lock.yaml', 'new\n');
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-workspace.yaml');
    expect(await readFile(path.join(workspace, 'pnpm-lock.yaml'), 'utf8')).toBe('old\n');
  });
});
