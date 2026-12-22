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
import { parse as parseYaml, parseDocument } from 'yaml';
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
      'actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc',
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
    // Pinned to a commit; which one is Renovate's to move.
    expect(create?.uses).toMatch(/^peter-evans\/create-pull-request@[0-9a-f]{40}$/);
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

// The shape of a real removal: `--apply` deletes entries with their comments, and `pnpm install --lockfile-only` drops
// the same entries from the lockfile's `overrides` (measured with pnpm 11.28.11) and moves nothing else.
const WORKSPACE_BEFORE = `packages:
  - .
allowBuilds:
  esbuild: false
minimumReleaseAge: 1440
overrides:
  # why this one
  stale: 1.0.0
  kept: 2.0.0
peerDependencyRules:
  ignoreMissing:
    - x
  allowedVersions:
    # why this allowance
    a>b: '1'
    c>d: '2'
`;
const WORKSPACE_AFTER = WORKSPACE_BEFORE.replace('  # why this one\n  stale: 1.0.0\n', '').replace(
  "    # why this allowance\n    a>b: '1'\n",
  '',
);
const LOCK_BEFORE = `lockfileVersion: '9.0'

overrides:
  stale: 1.0.0
  kept: 2.0.0

importers:

  .:
    dependencies:
      kept:
        specifier: 2.0.0
        version: 2.0.0

packages:

  kept@2.0.0:
    resolution: {integrity: sha512-good}
`;
const LOCK_AFTER = LOCK_BEFORE.replace('  stale: 1.0.0\n', '');

describe('shared Renovate preset — the override checker reaches its floor without waiting for the npm group', () => {
  it('gives the checker its own group, on no schedule, after the npm group rule it must override', async () => {
    const preset = JSON.parse(
      await readFile(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf8'),
    ) as { packageRules: readonly Record<string, unknown>[] };
    const npmGroup = preset.packageRules.findIndex(
      (rule) => rule['groupName'] === 'non-major dependencies',
    );
    const own = preset.packageRules.findIndex(
      (rule) =>
        (rule['matchPackageNames'] as string[] | undefined)?.includes(
          '@galanov-and-co/check-stale-overrides',
        ) === true,
    );
    expect(own).toBeGreaterThan(npmGroup);
    const { description, ...shape } = preset.packageRules[own] ?? {};
    expect(typeof description).toBe('string');
    expect(shape).toStrictEqual({
      matchManagers: ['npm'],
      matchPackageNames: ['@galanov-and-co/check-stale-overrides'],
      groupName: 'check-stale-overrides',
      groupSlug: 'check-stale-overrides',
      automerge: false,
      schedule: ['at any time'],
    });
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
    await put(workspace, 'pnpm-workspace.yaml', WORKSPACE_BEFORE);
    await put(workspace, 'pnpm-lock.yaml', LOCK_BEFORE);
    await put(artifact, 'pnpm-workspace.yaml', WORKSPACE_AFTER);
    await put(artifact, 'pnpm-lock.yaml', LOCK_AFTER);
    expect([...(await applyOverrideChange(artifact, workspace))].sort()).toEqual([
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
    ]);
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe(
      WORKSPACE_AFTER,
    );
    expect(await readFile(path.join(workspace, 'pnpm-lock.yaml'), 'utf8')).toBe(LOCK_AFTER);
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

  it('accepts the whole overrides and peer blocks going, when nothing else sat in them', async () => {
    const { applyOverrideChange } = await loadGuard();
    const before =
      "packages:\n  - .\noverrides:\n  # why\n  a: 1.0.0\npeerDependencyRules:\n  allowedVersions:\n    b>c: '2'\n";
    await put(workspace, 'pnpm-workspace.yaml', before);
    await put(artifact, 'pnpm-workspace.yaml', 'packages:\n  - .\n');
    await expect(applyOverrideChange(artifact, workspace)).resolves.toEqual([
      'pnpm-workspace.yaml',
    ]);
  });

  it.each([
    [
      'repoints a kept override',
      WORKSPACE_BEFORE.replace('kept: 2.0.0', 'kept: npm:attacker-pkg@1.0.0'),
    ],
    ['adds an override', WORKSPACE_AFTER.replace('kept: 2.0.0', 'kept: 2.0.0\n  added: 1.0.0')],
    ['adds a setting', `${WORKSPACE_AFTER}dangerouslyAllowAllBuilds: true\n`],
    ['edits a protected block', WORKSPACE_AFTER.replace('esbuild: false', 'esbuild: true')],
    [
      'drops a setting outside the two blocks',
      WORKSPACE_AFTER.replace('minimumReleaseAge: 1440\n', ''),
    ],
    ['drops a sibling peer rule', WORKSPACE_AFTER.replace('  ignoreMissing:\n    - x\n', '')],
    ['adds a comment', `# planted\n${WORKSPACE_AFTER}`],
    [
      'adds a no-break-space line, which YAML folds into the value above it',
      WORKSPACE_AFTER.replace('esbuild: false\n', 'esbuild: false\n   \u00a0\n'),
    ],
    ['adds a blank line', WORKSPACE_AFTER.replace('esbuild: false\n', 'esbuild: false\n\n')],
  ])('refuses a workspace file that %s, and writes nothing', async (_name, tampered) => {
    const { applyOverrideChange } = await loadGuard();
    await put(workspace, 'pnpm-workspace.yaml', WORKSPACE_BEFORE);
    await put(workspace, 'pnpm-lock.yaml', LOCK_BEFORE);
    await put(artifact, 'pnpm-workspace.yaml', tampered);
    await put(artifact, 'pnpm-lock.yaml', LOCK_AFTER);
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-workspace.yaml');
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe(
      WORKSPACE_BEFORE,
    );
    expect(await readFile(path.join(workspace, 'pnpm-lock.yaml'), 'utf8')).toBe(LOCK_BEFORE);
  });

  it.each([
    ['moves a resolution', LOCK_AFTER.replace('sha512-good', 'sha512-evil')],
    ['repoints an importer', LOCK_AFTER.replace('version: 2.0.0', 'version: 2.0.1')],
    [
      'adds a tarball',
      LOCK_AFTER.replace('{integrity: sha512-good}', '{tarball: https://evil.example/x.tgz}'),
    ],
    ['adds an override', LOCK_AFTER.replace('kept: 2.0.0', 'kept: 2.0.0\n  added: 1.0.0')],
    [
      'drops a package',
      LOCK_AFTER.replace('  kept@2.0.0:\n    resolution: {integrity: sha512-good}\n', ''),
    ],
  ])('refuses a lockfile that %s, and writes nothing', async (_name, tampered) => {
    const { applyOverrideChange } = await loadGuard();
    await put(workspace, 'pnpm-workspace.yaml', WORKSPACE_BEFORE);
    await put(workspace, 'frontend/pnpm-lock.yaml', LOCK_BEFORE);
    await put(artifact, 'pnpm-workspace.yaml', WORKSPACE_AFTER);
    await put(artifact, 'frontend/pnpm-lock.yaml', tampered);
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow(
      'frontend/pnpm-lock.yaml',
    );
    expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe(
      WORKSPACE_BEFORE,
    );
    expect(await readFile(path.join(workspace, 'frontend/pnpm-lock.yaml'), 'utf8')).toBe(
      LOCK_BEFORE,
    );
  });

  describe('a removed override on a direct dependency', () => {
    const lock = (specifier: string, version: string, catalogs = ''): string =>
      `lockfileVersion: '9.0'\n\n${catalogs}importers:\n\n  .:\n    dependencies:\n      ms:\n        specifier: ${specifier}\n        version: ${version}\n\npackages:\n\n  ms@2.1.3:\n    resolution: {integrity: sha512-good}\n`;
    const withOverride = (body: string): string =>
      body.replace('importers:', 'overrides:\n  ms: ^2.1.3\n\nimporters:');
    const catalogBlock = (specifier: string, version: string, name = 'ms'): string =>
      `catalogs:\n  default:\n    ${name}:\n      specifier: ${specifier}\n      version: ${version}\n\n`;
    const WORKSPACE = 'packages:\n  - .\ncatalog:\n  ms: ^2.1.3\noverrides:\n  ms: ^2.1.3\n';
    const WORKSPACE_KEPT = 'packages:\n  - .\ncatalog:\n  ms: ^2.1.3\n';

    const arrange = async (declared: string, after: string): Promise<void> => {
      await put(workspace, 'package.json', JSON.stringify({ dependencies: { ms: declared } }));
      await put(workspace, 'pnpm-workspace.yaml', WORKSPACE);
      await put(workspace, 'pnpm-lock.yaml', withOverride(lock('^2.1.3', '2.1.3')));
      await put(artifact, 'pnpm-workspace.yaml', WORKSPACE_KEPT);
      await put(artifact, 'pnpm-lock.yaml', after);
    };

    it('accepts the specifier returning to the manifest range', async () => {
      const { applyOverrideChange } = await loadGuard();
      await arrange('^2.1.0', lock('^2.1.0', '2.1.3'));
      await expect(applyOverrideChange(artifact, workspace)).resolves.toHaveLength(2);
    });

    it('accepts a catalog dependency gaining its catalogs entry at the same version', async () => {
      const { applyOverrideChange } = await loadGuard();
      await arrange('catalog:', lock("'catalog:'", '2.1.3', catalogBlock('^2.1.3', '2.1.3')));
      await expect(applyOverrideChange(artifact, workspace)).resolves.toHaveLength(2);
    });

    it.each([
      ['a specifier the manifest does not declare', '^2.1.0', lock('^9.9.9', '2.1.3')],
      ['a moved version', '^2.1.0', lock('^2.1.0', '2.1.4')],
      [
        'a catalogs version other than the resolved one',
        'catalog:',
        lock("'catalog:'", '2.1.3', catalogBlock('^2.1.3', '6.6.6')),
      ],
      [
        'a catalogs range other than the workspace catalog',
        'catalog:',
        lock("'catalog:'", '2.1.3', catalogBlock('^6.0.0', '2.1.3')),
      ],
      [
        'a catalogs entry for another package',
        'catalog:',
        lock("'catalog:'", '2.1.3', catalogBlock('^2.1.3', '2.1.3', 'other')),
      ],
      [
        'a catalogs entry with no direct dependency moved to it',
        '^2.1.3',
        lock('^2.1.3', '2.1.3', catalogBlock('^2.1.3', '2.1.3')),
      ],
      [
        'an empty catalogs block between top-level keys',
        '^2.1.3',
        lock('^2.1.3', '2.1.3', 'catalogs:\n  default:\n\n'),
      ],
      [
        'an empty catalogs block inside a package, which reparents the lines after it',
        '^2.1.3',
        lock('^2.1.3', '2.1.3').replace(
          '    resolution',
          'catalogs:\n  default:\n\n    resolution',
        ),
      ],
      [
        'a valid catalogs entry inside a package, which reparents the lines after it',
        'catalog:',
        lock("'catalog:'", '2.1.3').replace(
          '    resolution',
          `${catalogBlock('^2.1.3', '2.1.3')}    resolution`,
        ),
      ],
    ])('refuses %s, and writes nothing', async (_name, declared, after) => {
      const { applyOverrideChange } = await loadGuard();
      await arrange(declared, after);
      await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-lock.yaml');
      expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe(WORKSPACE);
    });
  });

  describe('a removed override that had replaced a peer range', () => {
    const lock = (peer: string, override = ''): string =>
      `lockfileVersion: '9.0'\n\n${override}packages:\n\n  vite@8.3.6:\n    resolution: {integrity: sha512-a}\n    peerDependencies:\n      sass: ^1.70.0\n      terser: ${peer}\n`;

    const arrange = async (after: string): Promise<void> => {
      const entry = "overrides:\n  'terser@5': ^5.51.3\n";
      await put(workspace, 'pnpm-workspace.yaml', `packages:\n  - .\n${entry}`);
      await put(artifact, 'pnpm-workspace.yaml', 'packages:\n  - .\n');
      await put(
        workspace,
        'pnpm-lock.yaml',
        lock('^5.51.3', 'overrides:\n  terser@5: ^5.51.3\n\n'),
      );
      await put(artifact, 'pnpm-lock.yaml', after);
    };

    it.each(['^5.16.0', "'>=5 || ^6'"])('accepts the range %s coming back', async (range) => {
      const { applyOverrideChange } = await loadGuard();
      await arrange(lock(range));
      await expect(applyOverrideChange(artifact, workspace)).resolves.toHaveLength(2);
    });

    it.each([
      ['another peer', lock('^5.16.0').replace('sass: ^1.70.0', 'sass: ^2.0.0')],
      ['a peer that is not a version range', lock('npm:evil@1.0.0')],
      ['a peer that opens a block scalar', lock('>-')],
      ['a resolution beside the range', lock('^5.16.0').replace('sha512-a', 'sha512-evil')],
    ])('refuses a change to %s', async (_name, after) => {
      const { applyOverrideChange } = await loadGuard();
      await arrange(after);
      await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-lock.yaml');
    });
  });

  describe('a removed first entry with a blank line after it', () => {
    // The yaml serializer leaves a line of the entry's indent where the entry and the blank line were.
    const BEFORE = `packages:
  - .
allowBuilds:
  esbuild: false

  sharp: false
overrides:
  # an earlier note

  # first
  stale: 1.0.0

  # second
  kept: 2.0.0
peerDependencyRules:
  allowedVersions:
    # first
    a>b: '1'

    # second
    c>d: '2'
`;
    const serializedWithout = (...keys: readonly (readonly string[])[]): string => {
      const doc = parseDocument(BEFORE);
      for (const key of keys) doc.deleteIn(key);
      return doc.toString();
    };
    const OVERRIDE = ['overrides', 'stale'];
    const ALLOWANCE = ['peerDependencyRules', 'allowedVersions', 'a>b'];

    it.each([
      ['the first override', [OVERRIDE]],
      ['the first peer allowance', [ALLOWANCE]],
      ['both', [OVERRIDE, ALLOWANCE]],
    ])('accepts the serializer output for %s', async (_name, keys) => {
      const { applyOverrideChange } = await loadGuard();
      await put(workspace, 'pnpm-workspace.yaml', BEFORE);
      await put(artifact, 'pnpm-workspace.yaml', serializedWithout(...keys));
      await expect(applyOverrideChange(artifact, workspace)).resolves.toHaveLength(1);
    });

    const GENUINE = BEFORE.replace('  # first\n  stale: 1.0.0\n\n', '  # first\n  \n');
    it.each([
      ['a wider whitespace line', BEFORE, GENUINE.replace('# first\n  \n', '# first\n   \n')],
      ['a no-break space', BEFORE, GENUINE.replace('# first\n  \n', '# first\n   \n')],
      [
        'a whitespace line beside a kept first entry',
        BEFORE,
        BEFORE.replace('  stale: 1.0.0\n\n', '  stale: 1.0.0\n  \n'),
      ],
      [
        'a whitespace line in a protected block',
        BEFORE,
        BEFORE.replace('  esbuild: false\n\n', '  \n'),
      ],
      [
        'a whitespace line where no blank line followed the entry',
        BEFORE.replace('  stale: 1.0.0\n\n', '  stale: 1.0.0\n'),
        GENUINE,
      ],
      [
        'a whitespace line with no entry left in the block',
        BEFORE,
        GENUINE.replace('  # second\n  kept: 2.0.0\n', ''),
      ],
    ])('refuses %s, and writes nothing', async (_name, before, tampered) => {
      const { applyOverrideChange } = await loadGuard();
      await put(workspace, 'pnpm-workspace.yaml', before);
      await put(artifact, 'pnpm-workspace.yaml', tampered);
      await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-workspace.yaml');
      expect(await readFile(path.join(workspace, 'pnpm-workspace.yaml'), 'utf8')).toBe(before);
    });
  });

  it('refuses an artifact without the workspace file, because --apply always edits it', async () => {
    const { applyOverrideChange } = await loadGuard();
    await put(artifact, 'pnpm-lock.yaml', 'new\n');
    await expect(applyOverrideChange(artifact, workspace)).rejects.toThrow('pnpm-workspace.yaml');
    expect(await readFile(path.join(workspace, 'pnpm-lock.yaml'), 'utf8')).toBe('old\n');
  });
});
