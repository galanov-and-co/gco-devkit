/**
 * UNIT — no job or step in devkit's own workflows or composite actions declares
 * `continue-on-error` outside the declared set (devkit/rules/reusable-workflows.md §14).
 *
 * WHAT IS GUARDED. `continue-on-error` turns a failed step into a green job. On a deploy,
 * a publish or a scan that is a gate that stops gating while every check stays green
 * (gco-devkit#355). So every job and step in `.github/workflows/*.y{a,}ml` and every step
 * in a composite `.github/actions/**\/action.y{a,}ml` is scanned, a location counts as
 * declared when the key is PRESENT whatever its value, and the declared set must equal
 * `PERMITTED` exactly. The scaffold templates may not contain the text at all.
 *
 * T2 proves the scan is not vacuous, T3 proves the real parse path sees an inserted key
 * in each of the four deploy locations the issue named, and T5 pins the file discovery.
 *
 * Leaf imports only: importing the acceptance harness barrel installs process signal
 * handlers and would turn this fast PR gate into an acceptance run.
 */

import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  compositeActionFiles,
  continueOnErrorScan,
  parseYamlDocument,
  templateWorkflowFiles,
  workflowFiles,
  type ContinueOnErrorScan,
} from '../harness/continue-on-error.js';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

/** Every location allowed to declare `continue-on-error`, sorted. */
const PERMITTED = [
  // The nightly's copy of devkit-ci.yml's test job, step for step (devkit-test-shards-contract.unit.test.ts).
  '.github/workflows/devkit-acceptance-nightly.yml#test#Preflight — can this job read a private tarball?',
  // Gates nothing: prints a diagnosis of the tarball fetch and lets the real install decide.
  '.github/workflows/devkit-ci.yml#test#Preflight — can this job read a private tarball?',
  // Re-asserted by `Gate on ledger firing` (devkit-osv-ledger-firing.unit.test.ts).
  '.github/workflows/gco-osv-scan.yml#osv-scan#ledger',
  // Re-asserted by the scan gate (§12; devkit-scan-gate-outcomes.unit.test.ts).
  '.github/workflows/gco-osv-scan.yml#osv-scan#scan',
  // Re-asserted by the scan gate (§12; devkit-scan-gate-outcomes.unit.test.ts).
  '.github/workflows/gco-secret-scan.yml#secret-scan#scan',
  // Re-asserted by the scan gate (§12; devkit-scan-gate-outcomes.unit.test.ts).
  '.github/workflows/gco-semgrep.yml#semgrep#scan',
];

/** Locations the scan must reach: the four gco-devkit#355 named, and one of each shape. */
const MUST_SCAN = [
  '.github/actions/deploy-workers/action.yml#Verify build artifacts exist',
  '.github/actions/deploy-workers/action.yml#wrangler',
  '.github/actions/deploy-workers/action.yml#Deploy to ${{ inputs.environment }}',
  '.github/actions/deploy-workers/action.yml#Publish summary',
  '.github/workflows/gco-workers-deploy.yml#deploy',
  '.github/workflows/gco-workers-deploy.yml#deploy#Deploy',
  '.github/workflows/gco-publish-npm.yml#publish#Publish package',
  '.github/actions/resolve-locked-tool/action.yml#resolve',
  // A `uses:` job.
  '.github/workflows/devkit-osv-scan.yml#osv-scan',
];

const DEPLOY_WORKERS = '.github/actions/deploy-workers/action.yml';
const WORKERS_DEPLOY = '.github/workflows/gco-workers-deploy.yml';
const WORKER_TEMPLATE = 'tools/create-gco-app/templates/.github/workflows/worker/deploy.yml.eta';

async function readRepoText(relPath: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, relPath), 'utf8');
}

async function scanAll(): Promise<ContinueOnErrorScan[]> {
  const scans: ContinueOnErrorScan[] = [];
  for (const file of await workflowFiles(DEVKIT_ROOT)) {
    scans.push(continueOnErrorScan(file, 'workflow', parseYamlDocument(await readRepoText(file))));
  }
  for (const file of await compositeActionFiles(DEVKIT_ROOT)) {
    scans.push(continueOnErrorScan(file, 'action', parseYamlDocument(await readRepoText(file))));
  }
  return scans;
}

/** Insert `line` after the one line equal to `anchor`; the anchor must match exactly once. */
function insertAfter(text: string, anchor: string, line: string): string {
  const lines = text.split('\n');
  const hits = lines.flatMap((l, i) => (l === anchor ? [i] : []));
  expect(hits.length).toBe(1);
  lines.splice((hits[0] ?? -1) + 1, 0, line);
  return lines.join('\n');
}

/** The message a promise rejects with, or `undefined` when it resolves. */
async function rejectionMessage(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

const wf = (text: string): ContinueOnErrorScan =>
  continueOnErrorScan('w.yml', 'workflow', parseYamlDocument(text));
const act = (text: string): ContinueOnErrorScan =>
  continueOnErrorScan('a/action.yml', 'action', parseYamlDocument(text));

function declaredIn(
  relPath: string,
  kind: 'workflow' | 'action',
  text: string,
): string[] {
  return continueOnErrorScan(relPath, kind, parseYamlDocument(text)).declared;
}

describe('devkit .github — continue-on-error only at the declared locations', () => {
  it('T1: the declared set equals PERMITTED and every file parses to a scannable shape', async () => {
    const scans = await scanAll();
    expect(scans.flatMap((s) => s.problems)).toEqual([]);
    expect(scans.flatMap((s) => s.declared).sort()).toEqual(PERMITTED);
  });

  it('T2: the scan is not vacuous — it reaches every location it must judge', async () => {
    expect((await workflowFiles(DEVKIT_ROOT)).length).toBeGreaterThan(0);
    expect((await compositeActionFiles(DEVKIT_ROOT)).length).toBeGreaterThan(0);
    const scanned = (await scanAll()).flatMap((s) => s.locations);
    expect(MUST_SCAN.filter((l) => !scanned.includes(l))).toEqual([]);
  });

  it('T3a: an inserted key on the deploy-workers Deploy step is seen', async () => {
    const text = await readRepoText(DEPLOY_WORKERS);
    expect(declaredIn(DEPLOY_WORKERS, 'action', text)).toEqual([]);
    const mutated = insertAfter(
      text,
      '    - name: Deploy to ${{ inputs.environment }}',
      '      continue-on-error: true',
    );
    expect(declaredIn(DEPLOY_WORKERS, 'action', mutated)).toEqual([
      `${DEPLOY_WORKERS}#Deploy to \${{ inputs.environment }}`,
    ]);
  });

  it('T3b: an inserted key on the deploy-workers wrangler resolver step is seen', async () => {
    const text = await readRepoText(DEPLOY_WORKERS);
    expect(declaredIn(DEPLOY_WORKERS, 'action', text)).toEqual([]);
    const mutated = insertAfter(
      text,
      "    - name: Resolve the wrangler version from the repository's lockfile",
      '      continue-on-error: true',
    );
    expect(declaredIn(DEPLOY_WORKERS, 'action', mutated)).toEqual([`${DEPLOY_WORKERS}#wrangler`]);
  });

  it('T3c: an inserted key on the gco-workers-deploy Deploy step is seen', async () => {
    const text = await readRepoText(WORKERS_DEPLOY);
    expect(declaredIn(WORKERS_DEPLOY, 'workflow', text)).toEqual([]);
    const mutated = insertAfter(text, '      - name: Deploy', '        continue-on-error: true');
    expect(declaredIn(WORKERS_DEPLOY, 'workflow', mutated)).toEqual([`${WORKERS_DEPLOY}#deploy#Deploy`]);
  });

  it('T3d: an inserted key on the gco-workers-deploy deploy job is seen', async () => {
    const text = await readRepoText(WORKERS_DEPLOY);
    expect(declaredIn(WORKERS_DEPLOY, 'workflow', text)).toEqual([]);
    const mutated = insertAfter(text, '  deploy:', '    continue-on-error: true');
    expect(declaredIn(WORKERS_DEPLOY, 'workflow', mutated)).toEqual([`${WORKERS_DEPLOY}#deploy`]);
  });

  it('T4: the scan reads each shape and value as the contract says', () => {
    // Key absent.
    expect(wf('jobs:\n  j:\n    steps:\n      - id: s\n        run: x\n')).toEqual({
      locations: ['w.yml#j', 'w.yml#j#s'],
      declared: [],
      problems: [],
    });
    // Any value counts: true, false, an expression.
    for (const value of ['true', 'false', '${{ matrix.experimental }}']) {
      expect(wf(`jobs:\n  j:\n    steps:\n      - id: s\n        continue-on-error: ${value}\n`)).toEqual({
        locations: ['w.yml#j', 'w.yml#j#s'],
        declared: ['w.yml#j#s'],
        problems: [],
      });
    }
    // A direct job and a `uses:` job.
    expect(
      wf('jobs:\n  d:\n    continue-on-error: true\n    steps: []\n  u:\n    uses: ./x.yml\n    continue-on-error: false\n'),
    ).toEqual({ locations: ['w.yml#d', 'w.yml#u'], declared: ['w.yml#d', 'w.yml#u'], problems: [] });
    // Step keys: id, else name, else index.
    expect(
      wf(
        'jobs:\n  j:\n    steps:\n      - id: a\n        name: A\n        continue-on-error: true\n' +
          '      - name: B\n        continue-on-error: true\n      - run: c\n        continue-on-error: true\n',
      ),
    ).toEqual({
      locations: ['w.yml#j', 'w.yml#j#a', 'w.yml#j#B', 'w.yml#j#[2]'],
      declared: ['w.yml#j#a', 'w.yml#j#B', 'w.yml#j#[2]'],
      problems: [],
    });
    // A `<<` merge key carries the declaration in.
    expect(
      wf('x: &base\n  continue-on-error: true\njobs:\n  j:\n    <<: *base\n    steps: []\n'),
    ).toEqual({ locations: ['w.yml#j'], declared: ['w.yml#j'], problems: [] });
    // No jobs mapping.
    expect(wf('{}')).toEqual({ locations: [], declared: [], problems: ['w.yml: no jobs mapping'] });
    // A composite step.
    expect(
      act("runs:\n  using: composite\n  steps:\n    - name: S\n      shell: bash\n      run: 'true'\n      continue-on-error: true\n"),
    ).toEqual({ locations: ['a/action.yml#S'], declared: ['a/action.yml#S'], problems: [] });
    // A composite with no steps.
    expect(act('runs:\n  using: composite\n')).toEqual({
      locations: [],
      declared: [],
      problems: ['a/action.yml: composite action with no steps'],
    });
    expect(act('runs:\n  using: composite\n  steps: []\n')).toEqual({
      locations: [],
      declared: [],
      problems: ['a/action.yml: composite action with no steps'],
    });
    // A non-composite action has no location and no problem.
    for (const runs of ['using: node24\n  main: index.js', 'using: docker\n  image: Dockerfile']) {
      expect(act(`runs:\n  ${runs}\n`)).toEqual({ locations: [], declared: [], problems: [] });
    }
  });

  it('T4b: `runs.using` is read ignoring case, as the runner reads it', () => {
    expect(
      act("runs:\n  using: Composite\n  steps:\n    - name: S\n      shell: bash\n      run: 'true'\n      continue-on-error: true\n"),
    ).toEqual({ locations: ['a/action.yml#S'], declared: ['a/action.yml#S'], problems: [] });
  });

  it('T4c: an unknown `runs.using`, or no `runs` mapping, is a problem', () => {
    for (const text of ['runs:\n  using: node99\n  main: index.js\n', 'name: no runs\n']) {
      expect(act(text)).toEqual({
        locations: [],
        declared: [],
        problems: ['a/action.yml: unknown runs.using'],
      });
    }
  });

  it('T4d: two steps sharing a location inside one job or one action is a problem', () => {
    expect(
      wf('jobs:\n  j:\n    steps:\n      - name: S\n        run: a\n      - name: S\n        run: b\n  k:\n    steps:\n      - name: S\n        run: c\n'),
    ).toEqual({
      locations: ['w.yml#j', 'w.yml#j#S', 'w.yml#j#S', 'w.yml#k', 'w.yml#k#S'],
      declared: [],
      problems: ['w.yml#j#S: more than one step has this location'],
    });
    expect(
      act("runs:\n  using: composite\n  steps:\n    - id: s\n      run: a\n    - id: s\n      run: b\n"),
    ).toEqual({
      locations: ['a/action.yml#s', 'a/action.yml#s'],
      declared: [],
      problems: ['a/action.yml#s: more than one step has this location'],
    });
  });

  describe('T5: file discovery', () => {
    let root: string;

    beforeAll(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'gco-coe-discovery-'));
      const files = [
        '.github/workflows/a.yml',
        '.github/workflows/b.yaml',
        '.github/workflows/c.txt',
        '.github/workflows/sub/d.yml',
        '.github/actions/x/action.yml',
        '.github/actions/y/action.yaml',
        '.github/actions/z/nested/action.yml',
        '.github/actions/x/node_modules/y/action.yml',
        'tools/create-gco-app/templates/.github/workflows/w.yml.eta',
        'tools/create-gco-app/templates/.github/dependabot.yml',
      ];
      for (const file of files) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), '');
      }
    });

    afterAll(async () => {
      await rm(root, { recursive: true, force: true });
    });

    it('lists workflows, composite actions and template files exactly', async () => {
      expect(await workflowFiles(root)).toEqual(['.github/workflows/a.yml', '.github/workflows/b.yaml']);
      expect(await compositeActionFiles(root)).toEqual([
        '.github/actions/x/action.yml',
        '.github/actions/y/action.yaml',
        '.github/actions/z/nested/action.yml',
      ]);
      expect(await templateWorkflowFiles(root)).toEqual([
        'tools/create-gco-app/templates/.github/dependabot.yml',
        'tools/create-gco-app/templates/.github/workflows/w.yml.eta',
      ]);
    });

    it('refuses a symbolic link instead of skipping it', async () => {
      const linked = await mkdtemp(path.join(tmpdir(), 'gco-coe-symlink-'));
      try {
        await mkdir(path.join(linked, '.github/workflows'), { recursive: true });
        await mkdir(path.join(linked, '.github/actions/real'), { recursive: true });
        await writeFile(path.join(linked, '.github/workflows/a.yml'), '');
        await writeFile(path.join(linked, '.github/actions/real/action.yml'), '');
        await symlink('a.yml', path.join(linked, '.github/workflows/link.yml'));
        await symlink('real', path.join(linked, '.github/actions/linked'));
        expect(await rejectionMessage(workflowFiles(linked))).toBe(
          '.github/workflows/link.yml: not a regular file or directory',
        );
        expect(await rejectionMessage(compositeActionFiles(linked))).toBe(
          '.github/actions/linked: not a regular file or directory',
        );
      } finally {
        await rm(linked, { recursive: true, force: true });
      }
    });
  });

  it('T6: no scaffold template under templates/.github contains continue-on-error', async () => {
    const files = await templateWorkflowFiles(DEVKIT_ROOT);
    expect(files.length).toBeGreaterThan(0);
    expect(files).toContain(WORKER_TEMPLATE);
    const texts = new Map<string, string>();
    for (const file of files) texts.set(file, await readRepoText(file));
    const containing = (m: Map<string, string>): string[] =>
      [...m].filter(([, text]) => text.includes('continue-on-error')).map(([file]) => file);
    expect(containing(texts)).toEqual([]);

    // Positive control: the same check flags an insertion in the worker deploy template.
    const mutated = new Map(texts);
    mutated.set(
      WORKER_TEMPLATE,
      insertAfter(texts.get(WORKER_TEMPLATE) ?? '', '  deploy:', '    continue-on-error: true'),
    );
    expect(containing(mutated)).toEqual([WORKER_TEMPLATE]);
  });
});
