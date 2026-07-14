/**
 * T1 structural — the scaffolder emits BORN-COMPLIANT CI workflows
 * (secrets-management plan, Phase 4.5).
 *
 * The portfolio convention (`core/rules/secrets.md` §4) binds every generated
 * repository. A project scaffolded today must already satisfy it, or the
 * portfolio re-accumulates the per-repo secret drift the convention exists to
 * remove. This suite proves all five properties on the EMITTED workflows of
 * real scaffolds — never on the `.eta` templates, which is the only way to
 * catch a violation introduced by conditional template logic:
 *
 *  (a) SHARED SECRETS BY NAME — every `secrets.<NAME>` an emitted workflow
 *      references is either the built-in `GITHUB_TOKEN` or one of the 8 shared
 *      secrets in the registry (`infra/overview/shared-config-and-secrets.md`), resolved
 *      from the organization secret. No emitted workflow REDEFINES a shared
 *      secret locally (no `on.workflow_call.secrets` naming one, no explicit
 *      `secrets:` mapping into a reusable).
 *  (b) PACKAGES-READ — a workflow whose reachable devkit reusables install
 *      `@galanov-and-co/*` (or pull a private ghcr.io image) declares
 *      `permissions: packages: read`. This is not decoration: GitHub lets a
 *      called workflow only MAINTAIN OR REDUCE the caller's token scopes, never
 *      elevate them, so a caller that omits `packages: read` strips it from the
 *      reusable that runs `pnpm install` and the install 403s. Auth is the
 *      built-in `GITHUB_TOKEN` + the per-package "Manage Actions access" grant
 *      (documented in the emitted README) — never a PAT, never an org secret.
 *  (c) PUBLIC CONFIG IS NOT A SECRET — `SENTRY_ORG` / `SENTRY_PROJECT` (and the
 *      other public-config vars) NEVER appear as `secrets.*`. They are public
 *      config (`core/rules/secrets.md` §2) and reach the mobile deploy reusable
 *      as INPUTS fed from repo `vars.*`.
 *  (d) `secrets: inherit` — every thin caller of a `gco-*` reusable transports
 *      secrets by inheritance (`core/rules/secrets.md` §4,
 *      `devkit/rules/reusable-workflows.md` §5), never an explicit map.
 *  (e) NO VALUES — no emitted workflow contains a secret value.
 *
 * No-op guard (§6.4): every property is asserted over a set first proven
 * NON-EMPTY — workflows found, reusable-caller jobs found, packages-installing
 * workflows found, shared secrets referenced by name. A scaffold that emitted
 * zero workflows would fail here rather than pass vacuously. Pure negatives
 * prove each predicate rejects the violation it claims to catch.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  getScenario,
  analyzeWorkflow,
  isDevkitAction,
  isDevkitReusableWorkflow,
  resolveReusable,
  DEVKIT_ROOT,
  type GeneratedScaffold,
} from '../harness/index.js';

// ─── The convention, as data ─────────────────────────────────────────────────

/**
 * The 8 shared secrets of the registry (`infra/overview/shared-config-and-secrets.md`).
 * Each becomes ONE organization secret; a scaffolded repo consumes it BY NAME
 * and never holds a duplicate. Names are load-bearing — the Phase 6 org-secret
 * cutover is settings-only precisely because these references stay identical.
 */
const SHARED_SECRETS = [
  'CLOUDFLARE_API_TOKEN',
  'DEPLOY_SSH_KEY',
  'EXPO_TOKEN',
  'SENTRY_AUTH_TOKEN',
  'RENOVATE_TOKEN',
  'RELEASE_PLEASE_TOKEN',
  'GOOGLE_PSI_API_KEY',
  'LHCI_GITHUB_APP_TOKEN',
] as const;

/** The built-in Actions token — auto-provided, never a stored/managed secret. */
const BUILTIN_TOKEN = 'GITHUB_TOKEN';

/** Public config that must NEVER travel as `secrets.*` (`core/rules/secrets.md` §2). */
const PUBLIC_CONFIG = [
  'SENTRY_ORG',
  'SENTRY_PROJECT',
  'CLOUDFLARE_PAGES_PROJECT_NAME',
  'PROJECT_NAME',
  'VPS_HOST',
  'STAGING_VPS_HOST',
] as const;

/** The scenarios whose emitted CI covers the full secret/permission surface. */
const SCENARIO_SLUGS = [
  'frontend-only',
  'single-worker',
  'mobile-only',
  'full-stack',
] as const;

/**
 * Literal shapes of a real credential. A match in an emitted workflow means a
 * VALUE was committed — property (e). (`ghp_`/`gho_`/`ghs_`/`ghu_` = GitHub
 * tokens, `github_pat_` = fine-grained PAT, `sk-` = Sentry/OpenAI-style key,
 * `xox?-` = Slack, `AKIA` = AWS, plus any PEM private key block.)
 */
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bgh[posu]_[A-Za-z0-9]{16,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-[A-Za-z0-9]{16,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

// ─── Pure helpers ────────────────────────────────────────────────────────────

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** Every `secrets.<NAME>` referenced in a workflow's raw text. */
function secretRefs(text: string): string[] {
  return [...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]!);
}

/** Every `vars.<NAME>` referenced in a workflow's raw text. */
function varRefs(text: string): string[] {
  return [...text.matchAll(/vars\.([A-Z0-9_]+)/g)].map((m) => m[1]!);
}

/**
 * True when a `permissions:` map grants packages read (a `write` scope subsumes
 * read, so `packages: write` satisfies the requirement too).
 */
function grantsPackagesRead(perms: unknown): boolean {
  const map = asRecord(perms);
  const scope = map?.['packages'];
  return scope === 'read' || scope === 'write';
}

/**
 * A caller's EFFECTIVE permissions for one job: a job-level `permissions:`
 * overrides the workflow-level block.
 */
function effectivePermissions(doc: unknown, jobKey: string): unknown {
  const root = asRecord(doc);
  const job = asRecord(asRecord(root?.['jobs'])?.[jobKey]);
  return job?.['permissions'] ?? root?.['permissions'];
}

/**
 * Does this devkit file (a reusable workflow or a composite action) pull
 * something from GitHub Packages? Two ways, both needing the token's
 * `packages: read` scope:
 *   - `pnpm install` — the scaffold's `.npmrc` scopes `@galanov-and-co/*` to
 *     npm.pkg.github.com, so ANY install in a scaffolded repo reads Packages.
 *   - a ghcr.io docker login — pulls a private `ghcr.io/galanov-and-co/*` image.
 */
function readsGitHubPackages(text: string): boolean {
  return text.includes('pnpm install') || /registry:\s*ghcr\.io/.test(text);
}

/** Resolve a devkit composite-action `uses:` to its `action.yml` on disk. */
function resolveDevkitAction(raw: string): string | undefined {
  if (!isDevkitAction(raw)) return undefined;
  const withoutRef = raw.split('@')[0] ?? raw;
  const repoRelative = withoutRef.slice('galanov-and-co/gco-devkit/'.length);
  return path.join(DEVKIT_ROOT, repoRelative, 'action.yml');
}

/**
 * Does the target reusable actually CONSUME a secret? Two ways, and the second
 * is why this cannot be read off the declared interface alone:
 *   - it declares `on.workflow_call.secrets`, or
 *   - it references `${{ secrets.X }}` for a NON-built-in X without declaring
 *     it (e.g. `gco-frontend-deploy-production` reads `secrets.CLOUDFLARE_API_TOKEN`
 *     with no `secrets:` block — that resolves ONLY under `secrets: inherit`).
 * The built-in `GITHUB_TOKEN` is always available to a called workflow, so it
 * never forces inheritance.
 */
const consumesCache = new Map<string, boolean>();

/**
 * Does the target reusable itself GRANT `packages: read`?
 *
 * This is the half the caller cannot supply. GitHub lets a called workflow only
 * MAINTAIN OR REDUCE the caller's token — never elevate it — so BOTH ends need
 * the scope: a caller that withholds it strips it from the reusable, and a
 * reusable that declares a narrower block throws away what the caller granted.
 * Asserting only the caller half is what let ten emitted workflows ship unable
 * to install `@galanov-and-co/*`.
 */
const calleeGrantsCache = new Map<string, boolean>();

/**
 * The pure core of the callee half — kept separate from the disk read so the
 * negative below can prove it REJECTS a reusable that declares only
 * `contents: read` (the exact shape that made ten emitted workflows inert).
 */
function declaresPackagesRead(yamlText: string): boolean {
  return grantsPackagesRead(asRecord(parseYaml(yamlText))?.['permissions']);
}

/**
 * Does THIS ONE reusable read GitHub Packages — itself, or through a devkit
 * composite action it uses?
 *
 * Per-JOB, deliberately. A workflow can call several reusables and only some of
 * them install: `common/release` calls `gco-release-upload-artifacts` (installs)
 * alongside `gco-release` and `gco-release-deploy-staging` (which deploy
 * prebuilt artifacts and must NOT be granted the scope). Asking "does this
 * WORKFLOW reach an installer?" would demand `packages: read` on those two as
 * well — over-granting exactly the scope this suite exists to keep minimal.
 */
const calleeReadsCache = new Map<string, boolean>();

async function reusableReadsPackages(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  const cached = calleeReadsCache.get(file);
  if (cached !== undefined) return cached;

  let reads = false;
  try {
    const text = await readFile(file, 'utf-8');
    reads = readsGitHubPackages(text);
    if (!reads) {
      // The install may hide in a devkit composite action (e.g. build-frontend).
      for (const m of text.matchAll(/uses:\s*(\S+)/g)) {
        const actionFile = resolveDevkitAction(m[1]!);
        if (!actionFile) continue;
        try {
          if (readsGitHubPackages(await readFile(actionFile, 'utf-8'))) {
            reads = true;
            break;
          }
        } catch {
          // Unresolved action — `t1-ci-command-mapping`'s concern, not ours.
        }
      }
    }
  } catch {
    reads = false;
  }
  calleeReadsCache.set(file, reads);
  return reads;
}

async function reusableGrantsPackagesRead(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  const cached = calleeGrantsCache.get(file);
  if (cached !== undefined) return cached;

  let grants = false;
  try {
    grants = declaresPackagesRead(await readFile(file, 'utf-8'));
  } catch {
    grants = false;
  }
  calleeGrantsCache.set(file, grants);
  return grants;
}

/**
 * Is the registry CREDENTIAL wired at all? The scope alone authorizes nothing —
 * `setup-node-pnpm` points npm at npm.pkg.github.com, so without an auth line
 * the install is anonymous and 403s on a private package. The devkit composite
 * writes `//npm.pkg.github.com/:_authToken=${{ github.token }}` before install.
 */
function writesRegistryAuthLine(text: string): boolean {
  return (
    text.includes('npm.pkg.github.com/:_authToken') &&
    text.includes('github.token')
  );
}

async function registryAuthIsWired(): Promise<boolean> {
  try {
    return writesRegistryAuthLine(
      await readFile(
        path.join(DEVKIT_ROOT, '.github/actions/setup-node-pnpm/action.yml'),
        'utf-8',
      ),
    );
  } catch {
    return false;
  }
}

async function reusableConsumesSecrets(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  const cached = consumesCache.get(file);
  if (cached !== undefined) return cached;

  let consumes = false;
  try {
    const text = await readFile(file, 'utf-8');
    const declared = asRecord(
      asRecord(
        asRecord(asRecord(parseYaml(text))?.['on'])?.['workflow_call'],
      )?.['secrets'],
    );
    consumes =
      Object.keys(declared ?? {}).length > 0 ||
      secretRefs(text).some((n) => n !== BUILTIN_TOKEN);
  } catch {
    consumes = false;
  }
  consumesCache.set(file, consumes);
  return consumes;
}

// ─── Per-workflow model ──────────────────────────────────────────────────────

/** One job of an emitted workflow that calls a devkit `gco-*` reusable. */
interface ReusableCallerJob {
  readonly jobKey: string;
  readonly ref: string;
  /** `'inherit'` · an explicit map's keys · `undefined` when no block. */
  readonly secrets: 'inherit' | Set<string> | undefined;
  /** The caller's `with:` map (input name → raw expression). */
  readonly with: Record<string, string>;
  /** Effective permissions for this job (job-level, else workflow-level). */
  readonly permissions: unknown;
  /** True when the TARGET reusable actually consumes a non-built-in secret. */
  readonly calleeConsumesSecrets: boolean;
  /** True when the TARGET reusable itself installs from GitHub Packages. */
  readonly calleeReadsPackages: boolean;
}

/** Everything the five properties are asserted against, per emitted workflow. */
interface EmittedWorkflow {
  readonly file: string;
  readonly text: string;
  readonly doc: unknown;
  readonly reusableJobs: readonly ReusableCallerJob[];
  /** Shared/built-in secret names referenced via `${{ secrets.X }}`. */
  readonly secretRefs: readonly string[];
  readonly varRefs: readonly string[];
  /** Secret names this workflow DECLARES in `on.workflow_call.secrets`. */
  readonly declaredCallSecrets: readonly string[];
  /** True when a reachable devkit reusable/action reads GitHub Packages. */
  readonly readsPackages: boolean;
}

/** Read every emitted workflow of a scaffold into the model above. */
async function readEmittedWorkflows(
  projectDir: string,
): Promise<EmittedWorkflow[]> {
  const wfDir = path.join(projectDir, '.github', 'workflows');
  let files: string[];
  try {
    files = (await readdir(wfDir)).filter(
      (f) => f.endsWith('.yml') || f.endsWith('.yaml'),
    );
  } catch {
    return [];
  }

  const out: EmittedWorkflow[] = [];
  for (const file of files.sort()) {
    const rel = `.github/workflows/${file}`;
    const text = await readFile(path.join(wfDir, file), 'utf-8');
    const doc: unknown = parseYaml(text);

    // Reusable-caller jobs, with their secret transport + inputs.
    const reusableJobs: ReusableCallerJob[] = [];
    for (const [jobKey, rawJob] of Object.entries(
      asRecord(asRecord(doc)?.['jobs']) ?? {},
    )) {
      const job = asRecord(rawJob);
      const ref = typeof job?.['uses'] === 'string' ? job['uses'] : undefined;
      if (!ref || !isDevkitReusableWorkflow(ref)) continue;
      const rawSecrets = job?.['secrets'];
      const secretsMap = asRecord(rawSecrets);
      const withMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(asRecord(job?.['with']) ?? {})) {
        withMap[k] = String(v);
      }
      reusableJobs.push({
        jobKey,
        ref,
        secrets:
          rawSecrets === 'inherit'
            ? 'inherit'
            : secretsMap
              ? new Set(Object.keys(secretsMap))
              : undefined,
        with: withMap,
        permissions: effectivePermissions(doc, jobKey),
        calleeConsumesSecrets: await reusableConsumesSecrets(ref),
        calleeReadsPackages: await reusableReadsPackages(ref),
      });
    }

    // Secrets this workflow declares as its OWN `workflow_call` interface — the
    // shape a local redefinition of a shared secret would take.
    const wcSecrets = asRecord(
      asRecord(asRecord(asRecord(doc)?.['on'])?.['workflow_call'])?.['secrets'],
    );

    // Walk the caller into every devkit reusable + composite action it reaches
    // and ask whether any of them reads GitHub Packages.
    const analysis = await analyzeWorkflow(projectDir, rel);
    const reachable = new Set<string>();
    for (const r of analysis.resolvedReusables) {
      const f = resolveReusable(r);
      if (f) reachable.add(f);
    }
    for (const u of analysis.usesRefs) {
      const f = resolveDevkitAction(u.raw);
      if (f) reachable.add(f);
    }
    let readsPackages = false;
    for (const f of reachable) {
      try {
        if (readsGitHubPackages(await readFile(f, 'utf-8'))) {
          readsPackages = true;
          break;
        }
      } catch {
        // A ref that does not resolve on disk is `t1-ci-command-mapping`'s
        // concern, not this suite's.
      }
    }

    out.push({
      file,
      text,
      doc,
      reusableJobs,
      secretRefs: secretRefs(text),
      varRefs: varRefs(text),
      declaredCallSecrets: wcSecrets ? Object.keys(wcSecrets) : [],
      readsPackages,
    });
  }
  return out;
}

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('T1 — scaffolded CI is born compliant with the secrets convention [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const workflows = new Map<string, EmittedWorkflow[]>();

  beforeAll(async () => {
    for (const slug of SCENARIO_SLUGS) {
      const scaffold = await generateViaCreate(getScenario(slug), {
        generateLockfile: false,
      });
      scaffolds.set(slug, scaffold);
      workflows.set(slug, await readEmittedWorkflows(scaffold.projectDir));
    }
  }, 300_000);

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  const all = (): EmittedWorkflow[] => [...workflows.values()].flat();

  // ── No-op guards — every property below is asserted over a NON-EMPTY set ───

  it('no-op guard — every scenario emitted workflows, reusable callers, and a packages-installing workflow', () => {
    for (const slug of SCENARIO_SLUGS) {
      const wfs = workflows.get(slug) ?? [];
      expect(wfs.length, `${slug}: emitted zero workflows`).toBeGreaterThan(0);
      expect(
        wfs.flatMap((w) => w.reusableJobs).length,
        `${slug}: emitted no gco-* reusable caller job`,
      ).toBeGreaterThan(0);
      expect(
        wfs.filter((w) => w.readsPackages).length,
        `${slug}: no workflow reaches a packages-installing reusable — the ` +
          'packages-read assertion would be vacuous',
      ).toBeGreaterThan(0);
    }
  });

  it('no-op guard — shared secrets ARE referenced by name across the scenarios', () => {
    const referenced = new Set(
      all()
        .flatMap((w) => w.secretRefs)
        .filter((n) => (SHARED_SECRETS as readonly string[]).includes(n)),
    );
    // With `secrets: inherit` most names never appear literally in a thin
    // caller; the direct (non-reusable) workflows still name theirs — proving
    // by-name consumption is really exercised.
    expect(
      [...referenced].sort(),
      'no shared secret is referenced by name anywhere — property (a) would be vacuous',
    ).not.toEqual([]);
  });

  // ── (a) shared secrets by name; no local redefinition ─────────────────────

  for (const slug of SCENARIO_SLUGS) {
    it(`${slug} — (a) every secrets.* reference is the built-in token or a registry shared secret`, () => {
      const allowed = new Set<string>([...SHARED_SECRETS, BUILTIN_TOKEN]);
      const offenders = (workflows.get(slug) ?? []).flatMap((w) =>
        w.secretRefs
          .filter((n) => !allowed.has(n))
          .map((n) => `${w.file}: secrets.${n}`),
      );
      expect(
        offenders,
        `${slug}: unknown secret referenced (not in the shared-secret registry): ${offenders.join(', ')}`,
      ).toEqual([]);
    });

    it(`${slug} — (a) no emitted workflow REDEFINES a shared secret locally`, () => {
      const offenders = (workflows.get(slug) ?? []).flatMap((w) => [
        // A local `workflow_call` secret declaration duplicating a shared name.
        ...w.declaredCallSecrets
          .filter((n) => (SHARED_SECRETS as readonly string[]).includes(n))
          .map((n) => `${w.file}: declares workflow_call secret '${n}'`),
        // An explicit `secrets:` map into a reusable re-plumbs the shared
        // secret instead of inheriting it.
        ...w.reusableJobs
          .filter((j) => j.secrets instanceof Set && j.secrets.size > 0)
          .map(
            (j) =>
              `${w.file}#${j.jobKey}: explicit secrets map [${[...(j.secrets as Set<string>)].join(', ')}]`,
          ),
      ]);
      expect(
        offenders,
        `${slug}: shared secret redefined locally: ${offenders.join('; ')}`,
      ).toEqual([]);
    });

    // ── (b) packages-read where packages are installed ──────────────────────

    it(`${slug} — (b) the packages-read chain holds END TO END: caller grants, callee grants, credential wired`, async () => {
      // Every INSTALLING call site, per job — not per workflow. A file like
      // `release.yml` calls one reusable that installs and two that only deploy
      // prebuilt artifacts; only the installer needs (and may have) the scope.
      const installingJobs = (workflows.get(slug) ?? []).flatMap((w) =>
        w.reusableJobs
          .filter((j) => j.calleeReadsPackages)
          .map((j) => ({ file: w.file, job: j })),
      );

      // Half 1 — the CALLER must grant the scope (a callee can never elevate it).
      const callerOffenders = installingJobs
        .filter(({ job }) => !grantsPackagesRead(job.permissions))
        .map(({ file, job }) => `${file}#${job.jobKey}`);
      expect(
        callerOffenders,
        `${slug}: reaches an installing reusable but the CALLER withholds packages: read ` +
          `(the reusable cannot elevate it back): ${callerOffenders.join(', ')}`,
      ).toEqual([]);

      // Half 2 — the CALLEE must grant it too. A reusable that declares a
      // narrower `permissions:` block REDUCES the token back down and throws
      // away what the caller granted, so the caller's grant alone is inert.
      const calleeOffenders: string[] = [];
      for (const { file, job } of installingJobs) {
        if (!(await reusableGrantsPackagesRead(job.ref))) {
          calleeOffenders.push(`${file}#${job.jobKey} → ${job.ref}`);
        }
      }
      expect(
        calleeOffenders,
        `${slug}: the CALLEE reusable installs but declares no packages: read, so it ` +
          `reduces the caller's token and the install 403s: ${calleeOffenders.join('; ')}`,
      ).toEqual([]);

      // No-op guard: this scenario really does exercise an installing call site.
      expect(
        installingJobs.length,
        `${slug}: no installing reusable is called — (b) would be vacuous`,
      ).toBeGreaterThan(0);

      // Half 3 — the CREDENTIAL. The scope authorizes; it does not authenticate.
      // Without the npmrc auth line the install is anonymous and 403s anyway.
      expect(
        await registryAuthIsWired(),
        'setup-node-pnpm does not write the GitHub Packages auth line — the scope is ' +
          'granted but no credential is presented, so private installs 403 regardless',
      ).toBe(true);
    });

    it(`${slug} — (b) packages auth is the built-in GITHUB_TOKEN, never a PAT`, () => {
      // A PAT would surface as some other secret name bound to npm/registry
      // auth. The only token an emitted workflow may use for Packages is the
      // built-in one — assert no NODE_AUTH_TOKEN/npm auth is wired to a
      // non-built-in secret.
      const offenders = (workflows.get(slug) ?? []).flatMap((w) =>
        [
          ...w.text.matchAll(
            /(NODE_AUTH_TOKEN|NPM_TOKEN|_authToken)\s*[:=]\s*\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g,
          ),
        ]
          .filter((m) => m[2] !== BUILTIN_TOKEN)
          .map((m) => `${w.file}: ${m[1]} ← secrets.${m[2]}`),
      );
      expect(
        offenders,
        `${slug}: GitHub Packages auth bound to a non-built-in token: ${offenders.join(', ')}`,
      ).toEqual([]);
    });

    // ── (c) public config never travels as a secret ─────────────────────────

    it(`${slug} — (c) SENTRY_ORG / SENTRY_PROJECT never appear as secrets.*`, () => {
      const offenders = (workflows.get(slug) ?? []).flatMap((w) =>
        w.secretRefs
          .filter((n) => (PUBLIC_CONFIG as readonly string[]).includes(n))
          .map((n) => `${w.file}: secrets.${n}`),
      );
      expect(
        offenders,
        `${slug}: public config transported as a secret (core/rules/secrets.md §2): ${offenders.join(', ')}`,
      ).toEqual([]);
    });

    // ── (d) secrets: inherit on gco-* reusable callers ──────────────────────

    it(`${slug} — (d) every gco-* reusable caller transports secrets via 'secrets: inherit', never an explicit map`, () => {
      const jobs = (workflows.get(slug) ?? []).flatMap((w) =>
        w.reusableJobs.map((j) => ({ file: w.file, job: j })),
      );

      // NEVER an explicit map — that re-plumbs each shared secret by hand and is
      // exactly the per-repo wiring the convention removes.
      const explicit = jobs
        .filter(({ job }) => job.secrets instanceof Set)
        .map(({ file, job }) => `${file}#${job.jobKey}`);
      expect(
        explicit,
        `${slug}: thin caller maps secrets explicitly instead of 'secrets: inherit' ` +
          `(core/rules/secrets.md §4, devkit/rules/reusable-workflows.md §5): ${explicit.join('; ')}`,
      ).toEqual([]);

      // `secrets: inherit` REQUIRED wherever the callee actually consumes a
      // secret. Where it consumes none, omitting the block is correct —
      // inheriting would hand every org secret to a workflow that needs none
      // (least privilege, core/rules/devops/cicd.md §7).
      const missing = jobs
        .filter(
          ({ job }) => job.calleeConsumesSecrets && job.secrets !== 'inherit',
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        missing,
        `${slug}: reusable consumes secrets but the caller does not inherit them: ${missing.join('; ')}`,
      ).toEqual([]);

      // …and NEVER where the callee consumes none. `secrets: inherit` hands the
      // callee EVERY org/repo secret; granting that to a workflow that needs no
      // secret is gratuitous exposure (least privilege, core/rules/devops/cicd.md).
      const gratuitous = jobs
        .filter(
          ({ job }) => job.secrets === 'inherit' && !job.calleeConsumesSecrets,
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        gratuitous,
        `${slug}: 'secrets: inherit' on a caller whose reusable consumes no secret — ` +
          `every org secret is exposed for nothing: ${gratuitous.join('; ')}`,
      ).toEqual([]);

      // No-op guard: this scenario really does exercise a secret-consuming
      // reusable, so the assertion above is not vacuous.
      expect(
        jobs.filter(({ job }) => job.calleeConsumesSecrets).length,
        `${slug}: no secret-consuming reusable is called — (d) would be vacuous`,
      ).toBeGreaterThan(0);
    });

    // ── (e) no secret values ────────────────────────────────────────────────

    it(`${slug} — (e) no emitted workflow contains a secret VALUE`, () => {
      const offenders = (workflows.get(slug) ?? []).flatMap((w) =>
        SECRET_VALUE_PATTERNS.filter((re) => re.test(w.text)).map(
          (re) => `${w.file}: matches ${re}`,
        ),
      );
      expect(
        offenders,
        `${slug}: secret value committed in a workflow: ${offenders.join(', ')}`,
      ).toEqual([]);

      // Every shared secret must be a `${{ secrets.X }}` EXPRESSION wherever it
      // is assigned — never a literal on the right-hand side.
      const literals = (workflows.get(slug) ?? []).flatMap((w) =>
        SHARED_SECRETS.flatMap((name) =>
          [
            ...w.text.matchAll(
              new RegExp(`^\\s*${name}\\s*:\\s*(.+)$`, 'gm'),
            ),
          ]
            .filter((m) => !m[1]!.includes('${{'))
            .map((m) => `${w.file}: ${name}: ${m[1]}`),
        ),
      );
      expect(
        literals,
        `${slug}: shared secret assigned a literal value: ${literals.join(', ')}`,
      ).toEqual([]);
    });
  }

  // ── (c) the positive half — the mobile deploy gets Sentry config from vars ─

  it('(c) mobile deploy passes sentry-org / sentry-project as INPUTS fed from vars.*', () => {
    const mobile = (workflows.get('mobile-only') ?? []).flatMap((w) =>
      w.reusableJobs
        .filter((j) => j.ref.includes('/gco-mobile-deploy.yml@'))
        .map((j) => ({ file: w.file, job: j })),
    );
    expect(
      mobile.length,
      'mobile-only emitted no gco-mobile-deploy caller — assertion would be vacuous',
    ).toBeGreaterThan(0);

    for (const { file, job } of mobile) {
      expect(job.with['sentry-org'], `${file}: sentry-org input`).toBe(
        '${{ vars.SENTRY_ORG }}',
      );
      expect(job.with['sentry-project'], `${file}: sentry-project input`).toBe(
        '${{ vars.SENTRY_PROJECT }}',
      );
    }
  });

  // ── Negatives — each predicate rejects the violation it claims to catch ────

  it('negative — the packages-read chain rejects a callee that drops the scope', async () => {
    // The bug this suite once passed over: the CALLEE declared only
    // `contents: read`, silently reducing the token the caller had granted.
    // Prove the callee-side predicate actually rejects that shape.
    const installing = [
      'galanov-and-co/gco-devkit/.github/workflows/gco-workers-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-doctor.yml@v1',
    ];
    for (const ref of installing) {
      expect(
        await reusableGrantsPackagesRead(ref),
        `${ref} installs but does not grant packages: read`,
      ).toBe(true);
    }
    // A reusable that grants nothing must be rejected.
    expect(
      await reusableGrantsPackagesRead(
        'galanov-and-co/gco-devkit/.github/workflows/does-not-exist.yml@v1',
      ),
    ).toBe(false);
  });

  it('negative — the predicates reject the violations they guard against', () => {
    // (b) a caller that withholds packages: read.
    expect(grantsPackagesRead({ contents: 'read' })).toBe(false);
    expect(grantsPackagesRead({ contents: 'read', packages: 'read' })).toBe(true);
    expect(grantsPackagesRead({ packages: 'write' })).toBe(true);
    expect(grantsPackagesRead(undefined)).toBe(false);

    // (b) a reusable that installs / pulls a private image is detected.
    expect(readsGitHubPackages('      - run: pnpm install --frozen-lockfile')).toBe(true);
    expect(readsGitHubPackages('        with:\n          registry: ghcr.io')).toBe(true);
    expect(readsGitHubPackages('      - run: go build ./...')).toBe(false);

    // (b) THE CALLEE HALF — the bug this suite missed the first time. A reusable
    // that declares only `contents: read` REDUCES the caller's token back down,
    // so the caller's grant is inert and the install 403s. It must be rejected.
    const calleeWithoutScope = [
      'on:',
      '  workflow_call:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  ci:',
      '    steps:',
      '      - run: pnpm install --frozen-lockfile',
    ].join('\n');
    const calleeWithScope = calleeWithoutScope.replace(
      '  contents: read',
      '  contents: read\n  packages: read',
    );
    expect(
      declaresPackagesRead(calleeWithoutScope),
      'a reusable that installs but declares only `contents: read` must be REJECTED',
    ).toBe(false);
    expect(declaresPackagesRead(calleeWithScope)).toBe(true);
    // `packages: write` subsumes read.
    expect(
      declaresPackagesRead('permissions:\n  packages: write\n'),
    ).toBe(true);

    // (b) THE CREDENTIAL HALF — the scope authorizes but does not authenticate.
    // A setup composite with no npmrc auth line leaves the install anonymous.
    const compositeWithoutAuth = [
      'runs:',
      '  using: "composite"',
      '  steps:',
      '    - uses: actions/setup-node@v6',
      '      with:',
      '        registry-url: https://npm.pkg.github.com',
    ].join('\n');
    const compositeWithAuth =
      compositeWithoutAuth +
      '\n    - shell: bash\n      run: echo "//npm.pkg.github.com/:_authToken=${{ github.token }}" >> ~/.npmrc\n';
    expect(
      writesRegistryAuthLine(compositeWithoutAuth),
      'a setup action that points npm at GitHub Packages but binds no credential must be REJECTED',
    ).toBe(false);
    expect(writesRegistryAuthLine(compositeWithAuth)).toBe(true);

    // (a)/(c) secret-reference extraction is real.
    expect(secretRefs('token: ${{ secrets.EXPO_TOKEN }}')).toEqual(['EXPO_TOKEN']);
    expect(secretRefs('SENTRY_ORG: ${{ secrets.SENTRY_ORG }}')).toEqual([
      'SENTRY_ORG',
    ]);
    expect(varRefs('sentry-org: ${{ vars.SENTRY_ORG }}')).toEqual(['SENTRY_ORG']);
    expect(secretRefs('sentry-org: ${{ vars.SENTRY_ORG }}')).toEqual([]);

    // (e) a committed value is caught; an expression is not.
    const value = 'ghp_' + 'a'.repeat(36);
    expect(SECRET_VALUE_PATTERNS.some((re) => re.test(`token: ${value}`))).toBe(true);
    expect(
      SECRET_VALUE_PATTERNS.some((re) =>
        re.test('token: ${{ secrets.RENOVATE_TOKEN }}'),
      ),
    ).toBe(false);
  });
});
