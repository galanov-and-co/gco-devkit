/**
 * T1 structural — mobile (Expo/React Native) component (execution plan §6.2,
 * §6.4, §6.7; design §9 T1 row).
 *
 * The generic all-scenario T1 files already cover the mobile scaffold where a
 * mobile scenario flows through them:
 *  - `t1-compose-config` — asserts EXACT compose service keys; its
 *    `expectedServiceKeys` omits mobile, so an erroneous `mobile-<name>` service
 *    would fail set-equality (the compose-opt-out guard, docker-gated).
 *  - `t1-dangling-refs` — `mobile-only` is a documented build-less scenario.
 *  - `t1-ci-command-mapping` — resolves `common/mobile/ci.yml` and asserts every
 *    mobile CI project-script (`format:check`/`lint:tsc`/`lint:code`/`test:unit`/
 *    `test:integration`/`compliance:licenses`) maps to a real mobile script.
 *
 * This file adds the mobile-SPECIFIC structural assertions that have no generic
 * home, on BOTH `create` and `add` entry points where the shape is add-path
 * sensitive (D7):
 *  1. compose opt-out — NO `mobile-*` service (a non-docker cross-check of the
 *     docker-gated `t1-compose-config` guard; §5.17).
 *  2. absence shape — a mobile-ONLY project ships NO `packages/openapi` package
 *     (mobile consumes APIs via the openapi `calls:` graph, generating its
 *     react-query client in-place; there is no shared openapi workspace).
 *  3. per-instance CI — one `mobile-<name>-ci.yml` per mobile component, plus the
 *     per-type `mobile-deploy.yml` (§6.7 per-instance emission).
 *  4. release-please — each mobile component registered as release-type `node`.
 *  5. workspace membership — `mobile/<name>` joined to the pnpm workspace.
 *  6. app identity — the rendered `app.config.ts` carries the reverse-DNS bundle
 *     ID `co.galanov.<project>.<component>` (org-independent — design §5.9) on
 *     BOTH `ios.bundleIdentifier` and `android.package`, and two mobile
 *     instances get DISTINCT bundle IDs.
 *  7. lefthook glob sanity — the 4 per-instance mobile pre-commit hooks
 *     (`-format`/`-lint-code`/`-lint-tsc`/`-test-unit`) each declare a glob that
 *     matches ≥1 scaffold file (§6.5 no-op guard, per instance).
 *
 * STRUCTURAL only (Phase 1 generate, no install) — cheap and always-run,
 * independent of capability gating.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  countGobwasMatches,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  listScaffoldFiles,
  readJsonFile,
  readYamlFile,
  releasePackagePaths,
  scaffoldHas,
  workspacePackageDirs,
  type GeneratedScaffold,
} from '../harness/index.js';

// The scaffolder generates every scenario with these fixed identity inputs
// (`harness/generate.ts` — PROJECT_NAME / ORG). Mirror them so the app-identity
// assertion computes the expected bundle ID exactly.
const PROJECT_NAME = 'acceptance-app';

/**
 * Reverse-DNS segment sanitizer — a VERBATIM port of the template's own logic
 * (`templates/components/mobile/app.config.ts.eta`): strip non-alphanumerics,
 * lowercase, and prefix `a` if the result starts with a digit. Kept in lockstep
 * so a template drift surfaces here as a mismatch, not a silent pass.
 */
function sanitizeSeg(s: string): string {
  const cleaned = s.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  return /^[0-9]/.test(cleaned) ? `a${cleaned}` : cleaned;
}

/** The bundle ID the template computes for a `<project>` / `<component>` pair. */
function expectedBundleId(project: string, component: string): string {
  return `co.galanov.${sanitizeSeg(project)}.${sanitizeSeg(component)}`;
}

/** Parsed `compose.yaml` service keys (empty when absent/serviceless). */
async function composeServiceKeys(projectDir: string): Promise<string[]> {
  const doc = (await readYamlFile(projectDir, 'compose.yaml')) as {
    services?: Record<string, unknown>;
  } | null;
  if (!doc || typeof doc !== 'object' || !doc.services) return [];
  return Object.keys(doc.services);
}

/** Scaffold-relative `.github/workflows/*.yml` basenames. */
async function workflowFiles(projectDir: string): Promise<string[]> {
  const files = await listScaffoldFiles(projectDir);
  return files
    .filter((f) => f.startsWith('.github/workflows/') && f.endsWith('.yml'))
    .map((f) => path.posix.basename(f));
}

/**
 * The 4 mobile pre-commit hook command keys for an instance, in emission order
 * (`src/scaffold/project-files/lefthook.ts` — `buildMobileHooks`).
 */
function mobileHookNames(name: string): string[] {
  return [
    `${name}-format`,
    `${name}-lint-code`,
    `${name}-lint-tsc`,
    `${name}-test-unit`,
  ];
}

/** Every glob-bearing lefthook pre-commit command, as `{ command, glob }`. */
function collectPreCommitGlobHooks(
  lefthook: unknown,
): { command: string; glob: string }[] {
  const out: { command: string; glob: string }[] = [];
  const pre = (lefthook as Record<string, unknown> | null)?.['pre-commit'];
  const commands = (pre as { commands?: Record<string, unknown> } | undefined)
    ?.commands;
  if (!commands) return out;
  for (const [command, raw] of Object.entries(commands)) {
    const glob = (raw as { glob?: unknown }).glob;
    if (typeof glob === 'string' && glob.length > 0) out.push({ command, glob });
  }
  return out;
}

/**
 * Shared per-scaffold mobile assertions (a mobile component named `name`).
 * Reused for both entry points and both instances of `full-multi-stack`.
 */
async function assertMobileInstance(
  scaffold: GeneratedScaffold,
  name: string,
): Promise<void> {
  const { projectDir } = scaffold;

  // (3) per-instance CI workflow + per-type deploy workflow.
  const workflows = await workflowFiles(projectDir);
  expect(
    workflows,
    `${scaffold.mode}: expected per-instance CI workflow mobile-${name}-ci.yml`,
  ).toContain(`mobile-${name}-ci.yml`);
  expect(
    workflows,
    `${scaffold.mode}: expected per-type mobile-deploy.yml`,
  ).toContain('mobile-deploy.yml');

  // (4) release-please registers the mobile component as release-type `node`.
  const releaseConfig = (await readJsonFile(
    projectDir,
    '.github/release-please-config.json',
  )) as { packages?: Record<string, { 'release-type'?: string }> };
  const entry = releaseConfig.packages?.[`mobile/${name}`];
  expect(
    entry,
    `${scaffold.mode}: no release-please entry for mobile/${name}`,
  ).toBeDefined();
  expect(
    entry?.['release-type'],
    `${scaffold.mode}: mobile/${name} must be release-type "node"`,
  ).toBe('node');
  const releasePaths = await releasePackagePaths(projectDir);
  expect(releasePaths).toContain(`mobile/${name}`);

  // (5) workspace membership — `mobile/<name>` joined the pnpm workspace.
  const wsDirs = await workspacePackageDirs(projectDir);
  expect(
    [...wsDirs.values()],
    `${scaffold.mode}: mobile/${name} not a pnpm workspace member`,
  ).toContain(`mobile/${name}`);

  // (6) app identity — rendered app.config.ts carries the reverse-DNS bundle ID
  // on ios.bundleIdentifier AND android.package (org-independent).
  const appConfig = await readFile(
    path.join(projectDir, 'mobile', name, 'app.config.ts'),
    'utf-8',
  );
  const bundleId = expectedBundleId(PROJECT_NAME, name);
  expect(
    appConfig,
    `${scaffold.mode}: mobile/${name} app.config.ts missing ios ` +
      `bundleIdentifier '${bundleId}'`,
  ).toContain(`bundleIdentifier: '${bundleId}'`);
  expect(
    appConfig,
    `${scaffold.mode}: mobile/${name} app.config.ts missing android ` +
      `package '${bundleId}'`,
  ).toContain(`package: '${bundleId}'`);
  // The fixed `co.galanov` root must NOT embed the org (design §5.9).
  expect(bundleId.startsWith('co.galanov.')).toBe(true);

  // (7) lefthook glob sanity — the 4 mobile pre-commit hooks each match ≥1 file.
  const lefthook = await readYamlFile(projectDir, 'lefthook.yml');
  const globHooks = collectPreCommitGlobHooks(lefthook);
  const files = await listScaffoldFiles(projectDir);
  for (const command of mobileHookNames(name)) {
    const hook = globHooks.find((h) => h.command === command);
    expect(
      hook,
      `${scaffold.mode}: lefthook.yml missing mobile hook "${command}"`,
    ).toBeDefined();
    const matches = countGobwasMatches(hook!.glob, files);
    expect(
      matches,
      `${scaffold.mode}: mobile hook "${command}" glob "${hook!.glob}" ` +
        `matched ZERO scaffold files (a stale/wrong-depth glob)`,
    ).toBeGreaterThan(0);
  }
}

describe('T1 — mobile structural (mobile-only, create + add) [T1]', () => {
  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('mobile-only');
    created = await generateViaCreate(scenario, { generateLockfile: false });
    added = await generateViaAdd(scenario, { generateLockfile: false });
  }, 6 * 60_000);

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  for (const mode of ['create', 'add'] as const) {
    describe(`${mode}-built`, () => {
      const get = () => (mode === 'create' ? created : added);

      // (1) compose opt-out — no `mobile-*` service (non-docker cross-check).
      it('compose.yaml has NO mobile service (opt-out, §5.17)', async () => {
        const keys = await composeServiceKeys(get().projectDir);
        const mobileServices = keys.filter((k) => k.startsWith('mobile-'));
        expect(
          mobileServices,
          `${mode}: compose.yaml unexpectedly declares mobile service(s)`,
        ).toEqual([]);
        // The stack still has its base proxy — proves we parsed a real file.
        expect(keys).toContain('traefik');
      });

      // (2) absence shape — a mobile-only project has NO openapi package.
      it('ships NO packages/openapi package (mobile-only absence shape)', async () => {
        const projectDir = get().projectDir;
        expect(
          await scaffoldHas(projectDir, 'packages/openapi'),
          `${mode}: mobile-only project must not emit packages/openapi`,
        ).toBe(false);
        const wsDirs = await workspacePackageDirs(projectDir);
        expect(
          [...wsDirs.keys()].filter((n) => n.includes('openapi')),
          `${mode}: mobile-only workspace must have no openapi package`,
        ).toEqual([]);
      });

      it('mobile "app" — per-instance CI, release, workspace, identity, hooks', async () => {
        await assertMobileInstance(get(), 'app');
      });
    });
  }
});

describe('T1 — mobile per-instance structural (full-multi-stack, §6.7) [T1]', () => {
  let scaffold: GeneratedScaffold;

  beforeAll(async () => {
    // Two mobile instances (`rider`, `driver`) — the only scenario that
    // exercises the per-instance / distinct-bundle-ID contract. Generate-only
    // (no install) so this stays a cheap T1 check.
    scaffold = await generateViaCreate(getScenario('full-multi-stack'), {
      generateLockfile: false,
    });
  }, 6 * 60_000);

  afterAll(async () => {
    if (scaffold) await cleanupDir(scaffold.scenarioDir);
  });

  it('emits a CI workflow per mobile instance', async () => {
    const workflows = await workflowFiles(scaffold.projectDir);
    expect(workflows).toContain('mobile-rider-ci.yml');
    expect(workflows).toContain('mobile-driver-ci.yml');
  });

  it('each mobile instance passes the full structural contract', async () => {
    await assertMobileInstance(scaffold, 'rider');
    await assertMobileInstance(scaffold, 'driver');
  });

  it('the two mobile instances get DISTINCT bundle IDs (§6.7)', () => {
    const rider = expectedBundleId(PROJECT_NAME, 'rider');
    const driver = expectedBundleId(PROJECT_NAME, 'driver');
    expect(rider).not.toBe(driver);
  });
});
