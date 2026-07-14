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
 *      references is either the built-in `GITHUB_TOKEN` or one of the 9 shared
 *      secrets in the registry (`infra/overview/shared-config-and-secrets.md`), resolved
 *      from the organization secret. No emitted workflow REDEFINES a shared
 *      secret locally (no `on.workflow_call.secrets` naming one, no explicit
 *      `secrets:` mapping into a reusable).
 *  (b) PACKAGE AUTH IS THE ORGANIZATION SECRET — `@galanov-and-co/*` packages are
 *      unlinked (`repository: null`), so the built-in `GITHUB_TOKEN` — scoped to
 *      its own repo — cannot read them at any permission level. Auth is the
 *      organization secret `PACKAGES_READ_TOKEN` (a classic `read:packages` PAT),
 *      and it reaches the install by ONE route: the thin caller inherits it, the
 *      reusable declares it and maps it at workflow-level `env:` as
 *      `GH_PACKAGES_TOKEN`, and `setup-node-pnpm` reads that from the job env
 *      (a composite cannot read the `secrets` context). Three sub-properties:
 *        (b1) npm install — a caller whose reachable reusable declares
 *             `PACKAGES_READ_TOKEN` MUST pass `secrets: inherit`, and that
 *             reusable MUST map it at workflow-level `env:`.
 *        (b2) private GHCR pull — a `docker/login-action` against ghcr.io that
 *             pulls a `galanov-and-co/*` image (the vrt-runner) MUST authenticate
 *             with `secrets.PACKAGES_READ_TOKEN`, never `secrets.GITHUB_TOKEN`:
 *             that image is unlinked too, so it is the same failure in the other
 *             registry.
 *        (b3) `packages: read` is now a FAILURE almost everywhere. Exactly ONE
 *             legitimate case survives: a job that inspects a REPO-LINKED ghcr.io
 *             image the calling repo itself published (`go/deploy.yml` →
 *             `gco-go-deploy.yml`), where the built-in token really does work.
 *             Anywhere else the scope authorizes nothing and violates least
 *             privilege (`core/rules/devops/cicd.md` §7).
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
 * The 9 shared secrets of the registry (`infra/overview/shared-config-and-secrets.md`).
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
  'PACKAGES_READ_TOKEN',
] as const;

/** The built-in Actions token — auto-provided, never a stored/managed secret. */
const BUILTIN_TOKEN = 'GITHUB_TOKEN';

/**
 * The organization secret that authenticates every read of a private
 * `@galanov-and-co/*` package — npm (`npm.pkg.github.com`) and container
 * (`ghcr.io`) alike. A classic PAT with `read:packages`; the ONLY credential that
 * can reach an unlinked (`repository: null`) package.
 */
const PACKAGES_SECRET = 'PACKAGES_READ_TOKEN';

/**
 * The env var the reusables map `PACKAGES_READ_TOKEN` to at workflow level, and
 * the name `setup-node-pnpm` reads from the inherited job environment. A
 * composite action cannot read the `secrets` context but does inherit the job's
 * env — this indirection IS the transport, so its name is a contract.
 */
const PACKAGES_ENV_VAR = 'GH_PACKAGES_TOKEN';

/**
 * The ONE caller→reusable pair that may still declare `packages: read`: the Go
 * deploy runs `docker manifest inspect` on a ghcr.io image the CALLING REPO
 * ITSELF published. That image is repo-linked, so the built-in token legitimately
 * reads it — no org secret needed, and no unlinked package involved.
 */
const REPO_LINKED_GHCR_REUSABLE = 'gco-go-deploy.yml';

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
 * Does this devkit file (a reusable workflow or a composite action) INSTALL from
 * npm.pkg.github.com? The scaffold's `.npmrc` scopes `@galanov-and-co/*` there,
 * so ANY `pnpm install` in a scaffolded repo reads private Packages.
 *
 * Split from the GHCR predicate below on purpose. The old suite fused the two
 * into one `readsGitHubPackages()` — which was harmless while both rode the same
 * built-in token, and is wrong now that they are two different auth paths with
 * two different failure modes (an npm 403 vs a container-pull 403).
 */
function installsPrivateNpmPackages(text: string): boolean {
  return text.includes('pnpm install');
}

/**
 * A LITERAL organization-namespaced container image (`ghcr.io/galanov-and-co/vrt-runner`).
 * Unlinked (`repository: null`) exactly like the npm packages, so the built-in
 * token cannot read it. Contrast `ghcr.io/${{ github.repository }}/…`, which
 * names an image the CALLING REPO itself published — repo-linked, and readable
 * with the built-in token.
 */
const PRIVATE_GHCR_IMAGE = /ghcr\.io\/galanov-and-co\/[a-z0-9._-]+/;

/** Does this workflow PUBLISH to GHCR? `packages: write` is the marker. */
function declaresPackagesWrite(text: string): boolean {
  return /^\s*packages:\s*write\s*$/m.test(text);
}

/**
 * Does this file log in to ghcr.io in order to PULL a private, unlinked
 * `galanov-and-co/*` image (the vrt-runner)? Three exclusions, each principled:
 *
 *   - no `docker/login-action` → not a credentialed pull at all.
 *     `ghcr.io/google/osv-scanner` is PUBLIC, so a bare `ghcr.io` mention is not
 *     enough; matching it would over-demand auth.
 *   - no LITERAL `ghcr.io/galanov-and-co/*` image → the target is
 *     `ghcr.io/${{ github.repository }}/…`, an image the calling repo published.
 *     That is repo-linked, so the built-in token legitimately reads it
 *     (`gco-go-deploy`'s `docker manifest inspect`) and no org secret is wanted.
 *   - `packages: write` → this is a PUBLISHER (`gco-publish-docker`,
 *     `gco-release-upload-artifacts`). It PUSHES with the built-in token, and a
 *     `read:packages` PAT could not push if it tried. Forcing the read token on
 *     a publisher would break the release path — the read and write credentials
 *     must not be conflated.
 */
function pullsPrivateGhcrImage(text: string): boolean {
  return (
    /uses:\s*docker\/login-action/.test(text) &&
    /registry:\s*ghcr\.io/.test(text) &&
    PRIVATE_GHCR_IMAGE.test(text) &&
    !declaresPackagesWrite(text)
  );
}

/** Either route into a private `@galanov-and-co/*` artifact. */
function readsPrivatePackages(text: string): boolean {
  return installsPrivateNpmPackages(text) || pullsPrivateGhcrImage(text);
}

/**
 * The password a `docker/login-action` against ghcr.io presents. Returns the
 * secret NAME (e.g. `PACKAGES_READ_TOKEN`), or `undefined` when there is no such
 * login. Kept pure so the negative below can prove it rejects a `GITHUB_TOKEN`
 * login — the shape that will 403 the moment Phase 7 removes the last
 * Actions-access grant.
 */
function ghcrLoginPassword(text: string): string | undefined {
  const m =
    /uses:\s*docker\/login-action[\s\S]{0,200}?registry:\s*ghcr\.io[\s\S]{0,200}?password:\s*\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/.exec(
      text,
    );
  return m?.[1];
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
 * Does the target reusable DECLARE `PACKAGES_READ_TOKEN` under
 * `on.workflow_call.secrets`?
 *
 * This is the callee half of the transport, and the caller cannot supply it: an
 * undeclared secret is simply not passed, `secrets: inherit` or not. It must be
 * `required: false` — a `required: true` would fail every caller that does not
 * inherit and destroy the `github.token` backout.
 */
const calleeDeclaresCache = new Map<string, boolean>();

/**
 * Pure core of the callee half — kept separate from the disk read so the negative
 * below can prove it REJECTS a reusable that installs but declares no secret
 * (which would leave the composite on the fallback token and 403 once the
 * per-package grants are gone).
 */
function declaresPackagesSecret(yamlText: string): boolean {
  const declared = asRecord(
    asRecord(
      asRecord(asRecord(parseYaml(yamlText))?.['on'])?.['workflow_call'],
    )?.['secrets'],
  );
  return declared !== undefined && PACKAGES_SECRET in declared;
}

/**
 * Does the reusable MAP the secret into the job environment at WORKFLOW level?
 *
 * The declaration alone delivers nothing. A composite action cannot read the
 * `secrets` context, so the secret must become an env var — and it must be at
 * workflow-level `env:`, the only place in a reusable that admits `secrets`
 * (`jobs.<id>.with.<input>` does not, which is why this is not a 30-call-site
 * change). Without this line the composite sees an empty `GH_PACKAGES_TOKEN`,
 * silently falls back to `github.token`, and 403s on an unlinked package.
 */
function mapsPackagesEnv(yamlText: string): boolean {
  const env = asRecord(asRecord(parseYaml(yamlText))?.['env']);
  const mapped = env?.[PACKAGES_ENV_VAR];
  return (
    typeof mapped === 'string' &&
    new RegExp(`secrets\\.${PACKAGES_SECRET}\\b`).test(mapped)
  );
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
    reads = readsPrivatePackages(text);
    if (!reads) {
      // The install may hide in a devkit composite action (e.g. build-frontend,
      // which is how gco-frontend-vrt-baselines installs without a direct
      // setup-node-pnpm call site).
      for (const m of text.matchAll(/uses:\s*(\S+)/g)) {
        const actionFile = resolveDevkitAction(m[1]!);
        if (!actionFile) continue;
        try {
          if (readsPrivatePackages(await readFile(actionFile, 'utf-8'))) {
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

async function reusableDeclaresPackagesSecret(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  const cached = calleeDeclaresCache.get(file);
  if (cached !== undefined) return cached;

  let declares = false;
  try {
    declares = declaresPackagesSecret(await readFile(file, 'utf-8'));
  } catch {
    declares = false;
  }
  calleeDeclaresCache.set(file, declares);
  return declares;
}

/** Does the reusable also MAP the declared secret into the job env? */
async function reusableMapsPackagesEnv(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  try {
    return mapsPackagesEnv(await readFile(file, 'utf-8'));
  } catch {
    return false;
  }
}

/**
 * Does the composite select the ORGANIZATION SECRET as the registry credential?
 *
 * Inverted from the old model, which asserted the auth line was hardcoded to
 * `github.token`. Three things are load-bearing and all three are asserted:
 *   - it reads `$GH_PACKAGES_TOKEN` (the org secret, via the job env);
 *   - it RETAINS a `github.token` fallback — that is the one-step backout, and
 *     deleting it would strand every consumer the moment the secret is rotated;
 *   - the fallback ANNOUNCES itself with a `::warning`. An unannounced fallback
 *     is precisely the failure this plan exists to remove: it turns "the org
 *     secret is broken" into a silent green tick, because the surviving
 *     per-package grants let the built-in token succeed anyway.
 */
function selectsPackagesTokenWithFallback(text: string): boolean {
  return (
    text.includes('npm.pkg.github.com/:_authToken') &&
    text.includes(PACKAGES_ENV_VAR) &&
    text.includes('github.token') &&
    text.includes('::warning') &&
    writesCredentialWherePnpmReadsIt(text)
  );
}

/**
 * A credential written to the WRONG FILE authenticates nothing — and fails in the most
 * expensive way available: public deps still install, so the job runs for minutes and
 * only the private `@galanov-and-co/*` tarballs 401.
 *
 * `actions/setup-node`'s `registry-url` (which this composite sets) redirects npm's
 * userconfig to a temp file via `NPM_CONFIG_USERCONFIG`, seeding it with a
 * `${NODE_AUTH_TOKEN}` placeholder. pnpm reads THAT file, never `~/.npmrc`. Writing to
 * `~/.npmrc` — the obvious thing, and what this composite originally did — is therefore
 * a silent no-op for every consumer that actually fetches from the registry.
 *
 * It shipped because nothing in devkit's own CI fetches these packages (they resolve as
 * workspace links), so only a freshly scaffolded repo could catch it. Hence this guard.
 */
function writesCredentialWherePnpmReadsIt(text: string): boolean {
  return (
    text.includes('NPM_CONFIG_USERCONFIG') &&
    // The redirect must be honoured on the SAME line that writes the token, not merely
    // mentioned in a comment somewhere in the file.
    /_authToken=.*>>\s*"?\$\{?NPMRC/.test(text) &&
    appendsNewlineSafely(text)
  );
}

/**
 * The second half of the same bug, and the one that actually bit: `actions/setup-node`
 * writes its npmrc with **no trailing newline**, so `echo "…" >> "$NPMRC"` SPLICES the
 * credential onto the end of its last line. Observed in CI, verbatim:
 *
 *   @galanov-and-co:registry=https://npm.pkg.github.com///npm.pkg.github.com/:_authToken=<token>
 *
 * The result is a corrupt scoped-registry URL (404) and NO real `_authToken` line at all —
 * so setup-node's `${NODE_AUTH_TOKEN}` placeholder, a literal dummy, stays the only
 * credential and every private tarball 401s while public deps install happily.
 *
 * Only a leading-newline append is safe. `echo` is not enough, and neither is writing to
 * the right file.
 */
function appendsNewlineSafely(text: string): boolean {
  return /printf\s+'\\n\/\/npm\.pkg\.github\.com\/:_authToken=%s\\n'/.test(text);
}

async function registryAuthIsWired(): Promise<boolean> {
  try {
    return selectsPackagesTokenWithFallback(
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
  /** True when the TARGET reusable reads a private package (npm or GHCR). */
  readonly calleeReadsPackages: boolean;
  /** True when the TARGET reusable declares `PACKAGES_READ_TOKEN`. */
  readonly calleeDeclaresPackagesSecret: boolean;
  /** True when the TARGET reusable maps it at workflow-level `env:`. */
  readonly calleeMapsPackagesEnv: boolean;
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
        calleeDeclaresPackagesSecret: await reusableDeclaresPackagesSecret(ref),
        calleeMapsPackagesEnv: await reusableMapsPackagesEnv(ref),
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
        if (readsPrivatePackages(await readFile(f, 'utf-8'))) {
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

    it(`${slug} — (b1) the package-auth chain holds END TO END: caller inherits, callee declares + maps, composite selects`, async () => {
      // Every call site that reads a private package, per job — not per workflow.
      // `release.yml` calls one reusable that installs and two that only deploy
      // prebuilt artifacts; only the installer needs the credential.
      const installingJobs = (workflows.get(slug) ?? []).flatMap((w) =>
        w.reusableJobs
          .filter((j) => j.calleeReadsPackages)
          .map((j) => ({ file: w.file, job: j })),
      );

      // Half 1 — the CALLEE must DECLARE the secret. An undeclared secret is not
      // passed, `secrets: inherit` or not.
      const undeclared = installingJobs
        .filter(({ job }) => !job.calleeDeclaresPackagesSecret)
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        undeclared,
        `${slug}: the CALLEE reads private packages but declares no ${PACKAGES_SECRET}, so ` +
          `the credential never reaches it: ${undeclared.join('; ')}`,
      ).toEqual([]);

      // Half 2 — the CALLEE must MAP it at workflow-level `env:`. Declaring it
      // and never mapping it leaves the composite with an empty
      // GH_PACKAGES_TOKEN — it falls back to github.token and 403s on an
      // unlinked package.
      const unmapped = installingJobs
        .filter(({ job }) => !job.calleeMapsPackagesEnv)
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        unmapped,
        `${slug}: the CALLEE declares ${PACKAGES_SECRET} but never maps it to ` +
          `${PACKAGES_ENV_VAR} at workflow-level env: — a composite cannot read the ` +
          `secrets context, so the credential is inert: ${unmapped.join('; ')}`,
      ).toEqual([]);

      // Half 3 — the CALLER must INHERIT. Without `secrets: inherit` the declared
      // secret arrives empty. This is the property the templates must satisfy.
      const notInherited = installingJobs
        .filter(({ job }) => job.secrets !== 'inherit')
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        notInherited,
        `${slug}: the CALLER reaches a reusable that reads private packages but does not ` +
          `pass 'secrets: inherit', so ${PACKAGES_SECRET} arrives empty and the install ` +
          `403s: ${notInherited.join('; ')}`,
      ).toEqual([]);

      // No-op guard: this scenario really does exercise a package-reading call site.
      expect(
        installingJobs.length,
        `${slug}: no package-reading reusable is called — (b1) would be vacuous`,
      ).toBeGreaterThan(0);

      // Half 4 — the COMPOSITE must select the org secret (with an announced
      // fallback). The transport delivers the token; this is what USES it.
      expect(
        await registryAuthIsWired(),
        `setup-node-pnpm does not select $${PACKAGES_ENV_VAR} for the GitHub Packages auth ` +
          'line, or has lost its announced github.token fallback — the credential is ' +
          'delivered but never presented, so private installs 403 regardless',
      ).toBe(true);
    });

    it(`${slug} — (b3) 'packages: read' survives ONLY on the repo-linked GHCR inspect`, () => {
      // The built-in token cannot read an unlinked package at ANY scope, so a
      // `packages: read` declaration now authorizes nothing — except on the Go
      // deploy, which inspects an image THIS repo published (repo-linked).
      // Anywhere else it is dead scope and violates least privilege
      // (core/rules/devops/cicd.md §7).
      const offenders = (workflows.get(slug) ?? [])
        .filter((w) => grantsPackagesRead(asRecord(w.doc)?.['permissions']))
        .filter(
          (w) =>
            // `packages: write` (release.yml) is a PUBLISH scope, not a read scope.
            asRecord(asRecord(w.doc)?.['permissions'])?.['packages'] !== 'write',
        )
        .filter(
          (w) =>
            !w.reusableJobs.some((j) =>
              j.ref.includes(REPO_LINKED_GHCR_REUSABLE),
            ),
        )
        .map((w) => w.file);
      expect(
        offenders,
        `${slug}: declares 'packages: read' but reaches no repo-linked GHCR inspect — the ` +
          `built-in token cannot read unlinked @galanov-and-co/* packages at any scope, so ` +
          `this grants nothing and must go: ${offenders.join(', ')}`,
      ).toEqual([]);
    });

    it(`${slug} — (b) one-store rule: no repo-local duplicate of ${PACKAGES_SECRET}`, () => {
      // core/rules/secrets.md §3. A repo-level secret of the same name SHADOWS
      // the organization one, silently defeating rotate-once-propagate. A
      // scaffolded repo must consume the org secret by inheritance only: never
      // declare it as its own `workflow_call` interface, never map it explicitly
      // into a reusable, and never bind npm auth to any OTHER secret.
      const offenders = (workflows.get(slug) ?? []).flatMap((w) => [
        ...w.declaredCallSecrets
          .filter((n) => n === PACKAGES_SECRET)
          .map((n) => `${w.file}: declares workflow_call secret '${n}'`),
        ...w.reusableJobs
          .filter(
            (j) => j.secrets instanceof Set && j.secrets.has(PACKAGES_SECRET),
          )
          .map((j) => `${w.file}#${j.jobKey}: maps ${PACKAGES_SECRET} explicitly`),
        // npm auth bound to anything other than the one organization secret.
        ...[
          ...w.text.matchAll(
            /(NODE_AUTH_TOKEN|NPM_TOKEN|_authToken)\s*[:=]\s*\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}/g,
          ),
        ]
          .filter((m) => m[2] !== PACKAGES_SECRET)
          .map((m) => `${w.file}: ${m[1]} ← secrets.${m[2]}`),
      ]);
      expect(
        offenders,
        `${slug}: ${PACKAGES_SECRET} duplicated, re-plumbed, or npm auth bound to another ` +
          `secret (core/rules/secrets.md §3 one-store rule): ${offenders.join('; ')}`,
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

  // ── (b2) the private GHCR pull rides the SAME organization secret ──────────

  it('(b2) every ghcr.io login that pulls a private galanov-and-co image uses PACKAGES_READ_TOKEN', async () => {
    // `ghcr.io/galanov-and-co/vrt-runner` is a PRIVATE, UNLINKED container
    // package — the same failure as the npm packages, in the other registry. It
    // survives on GITHUB_TOKEN today only because an Actions-access grant still
    // covers each repo, and Phase 7 removes those grants. A regression to
    // `secrets.GITHUB_TOKEN` here would 403 frontend VRT in every repo the day
    // the last grant goes, so this is a standing guard, not a one-off check.
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const files = (await readdir(wfDir)).filter((f) => f.endsWith('.yml'));

    const logins: { file: string; password: string | undefined }[] = [];
    for (const f of files) {
      const text = await readFile(path.join(wfDir, f), 'utf-8');
      if (!pullsPrivateGhcrImage(text)) continue;
      logins.push({ file: f, password: ghcrLoginPassword(text) });
    }

    // No-op guard: the two frontend reusables really do log in to ghcr.io.
    expect(
      logins.map((l) => l.file).sort(),
      'no devkit reusable logs in to ghcr.io — (b2) would be vacuous',
    ).toEqual(['gco-frontend-ci.yml', 'gco-frontend-vrt-baselines.yml']);

    const offenders = logins
      .filter((l) => l.password !== PACKAGES_SECRET)
      .map((l) => `${l.file}: password ← secrets.${l.password ?? '<none>'}`);
    expect(
      offenders,
      `a private ghcr.io pull authenticates with something other than ${PACKAGES_SECRET}. ` +
        'The built-in token reaches the vrt-runner image only through a per-package ' +
        `Actions-access grant, which Phase 7 removes: ${offenders.join('; ')}`,
    ).toEqual([]);
  });

  // ── Negatives — each predicate rejects the violation it claims to catch ────

  it('negative — the package-auth chain rejects a callee that declares or maps nothing', async () => {
    // Every reusable a scaffolded repo can reach that reads private packages
    // must BOTH declare the secret and map it. Assert on the real files.
    const installing = [
      'galanov-and-co/gco-devkit/.github/workflows/gco-workers-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-doctor.yml@v1',
      // Installs only THROUGH the build-frontend composite — no direct
      // setup-node-pnpm call site. The one the transitive walk exists to catch.
      'galanov-and-co/gco-devkit/.github/workflows/gco-frontend-vrt-baselines.yml@v1',
    ];
    for (const ref of installing) {
      expect(
        await reusableDeclaresPackagesSecret(ref),
        `${ref} reads private packages but does not declare ${PACKAGES_SECRET}`,
      ).toBe(true);
      expect(
        await reusableMapsPackagesEnv(ref),
        `${ref} declares ${PACKAGES_SECRET} but does not map it to ${PACKAGES_ENV_VAR}`,
      ).toBe(true);
    }

    // The one reusable that legitimately keeps `packages: read` needs NEITHER —
    // it never installs and never pulls an unlinked image.
    const goDeploy =
      'galanov-and-co/gco-devkit/.github/workflows/gco-go-deploy.yml@v1';
    expect(await reusableReadsPackages(goDeploy)).toBe(false);

    // A reusable that declares nothing must be rejected.
    expect(
      await reusableDeclaresPackagesSecret(
        'galanov-and-co/gco-devkit/.github/workflows/does-not-exist.yml@v1',
      ),
    ).toBe(false);
  });

  it('negative — the predicates reject the violations they guard against', () => {
    // (b3) permission-scope extraction is real.
    expect(grantsPackagesRead({ contents: 'read' })).toBe(false);
    expect(grantsPackagesRead({ contents: 'read', packages: 'read' })).toBe(true);
    expect(grantsPackagesRead({ packages: 'write' })).toBe(true);
    expect(grantsPackagesRead(undefined)).toBe(false);

    // (b) the two package-read routes are told APART, not fused. `pnpm install`
    // is an npm read; a docker/login-action against ghcr.io is a container read.
    // A bare `ghcr.io` mention is NEITHER — `ghcr.io/google/osv-scanner` is
    // public and needs no credential, so matching it would over-demand auth.
    expect(installsPrivateNpmPackages('      - run: pnpm install --frozen-lockfile')).toBe(true);
    expect(installsPrivateNpmPackages('      - run: go build ./...')).toBe(false);
    expect(pullsPrivateGhcrImage('      - run: pnpm install')).toBe(false);

    const login = [
      '      - uses: docker/login-action@v3',
      '        with:',
      '          registry: ghcr.io',
    ].join('\n');
    expect(
      pullsPrivateGhcrImage('        image: ghcr.io/google/osv-scanner:v2'),
      'a bare ghcr.io reference with no docker login is a PUBLIC pull and needs no credential',
    ).toBe(false);
    expect(
      pullsPrivateGhcrImage(`${login}\n      - run: docker pull ghcr.io/galanov-and-co/vrt-runner:1\n`),
      'a credentialed pull of the UNLINKED org image is exactly what needs the org secret',
    ).toBe(true);
    expect(
      pullsPrivateGhcrImage(
        `${login}\n      - run: docker manifest inspect ghcr.io/\${{ github.repository }}/api:1\n`,
      ),
      'an image the CALLING REPO published is repo-linked — the built-in token reads it, ' +
        'so this must NOT be forced onto the org secret',
    ).toBe(false);
    expect(
      pullsPrivateGhcrImage(
        `permissions:\n  packages: write\n${login}\n      - run: docker push ghcr.io/galanov-and-co/vrt-runner:1\n`,
      ),
      'a PUBLISHER pushes with the built-in token — a read:packages PAT cannot push, so ' +
        'the read and write credentials must not be conflated',
    ).toBe(false);

    // (b2) a ghcr.io login on the BUILT-IN token must be rejected — that is the
    // shape that 403s the moment Phase 7 removes the last Actions-access grant.
    const ghcrLogin = (secret: string) =>
      [
        '      - uses: docker/login-action@v3',
        '        with:',
        '          registry: ghcr.io',
        '          username: ${{ github.actor }}',
        `          password: \${{ secrets.${secret} }}`,
      ].join('\n');
    expect(ghcrLoginPassword(ghcrLogin('GITHUB_TOKEN'))).toBe(BUILTIN_TOKEN);
    expect(ghcrLoginPassword(ghcrLogin(PACKAGES_SECRET))).toBe(PACKAGES_SECRET);
    expect(ghcrLoginPassword('      - run: pnpm install')).toBeUndefined();

    // (b1) THE CALLEE HALVES. A reusable that installs but declares no secret —
    // or declares it and never maps it — leaves the composite with an empty
    // GH_PACKAGES_TOKEN, silently on the github.token fallback, and 403s on an
    // unlinked package. Both shapes must be REJECTED.
    const calleeBare = [
      'on:',
      '  workflow_call:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  ci:',
      '    steps:',
      '      - run: pnpm install --frozen-lockfile',
    ].join('\n');
    const calleeDeclaresOnly = calleeBare.replace(
      '  workflow_call:',
      `  workflow_call:\n    secrets:\n      ${PACKAGES_SECRET}:\n        required: false`,
    );
    const calleeDeclaresAndMaps = calleeDeclaresOnly.replace(
      'permissions:',
      `env:\n  ${PACKAGES_ENV_VAR}: \${{ secrets.${PACKAGES_SECRET} }}\npermissions:`,
    );
    expect(
      declaresPackagesSecret(calleeBare),
      'a reusable that installs but declares no PACKAGES_READ_TOKEN must be REJECTED',
    ).toBe(false);
    expect(declaresPackagesSecret(calleeDeclaresOnly)).toBe(true);
    expect(
      mapsPackagesEnv(calleeDeclaresOnly),
      'declaring the secret without mapping it to GH_PACKAGES_TOKEN leaves it INERT — a ' +
        'composite cannot read the secrets context — and must be REJECTED',
    ).toBe(false);
    expect(mapsPackagesEnv(calleeDeclaresAndMaps)).toBe(true);
    // A JOB-level env mapping does not count: `secrets` is available there, but
    // the workflow-level block is what the convention pins, and job-level would
    // have to be repeated per job (and silently missed on a new one).
    expect(
      mapsPackagesEnv(
        `on:\n  workflow_call:\njobs:\n  ci:\n    env:\n      ${PACKAGES_ENV_VAR}: \${{ secrets.${PACKAGES_SECRET} }}\n`,
      ),
    ).toBe(false);

    // (b1) THE COMPOSITE HALF — the transport delivers the token; this USES it.
    // Three regressions must all be rejected: no auth line at all; an auth line
    // still hardcoded to github.token (the OLD model); and a fallback that does
    // not announce itself (which turns a broken org secret into a silent pass).
    const compositeBase = [
      'runs:',
      '  using: "composite"',
      '  steps:',
      '    - uses: actions/setup-node@v6',
      '      with:',
      '        registry-url: https://npm.pkg.github.com',
    ].join('\n');
    const compositeOldModel =
      compositeBase +
      '\n    - shell: bash\n      run: echo "//npm.pkg.github.com/:_authToken=${{ github.token }}" >> ~/.npmrc\n';
    const compositeSilentFallback =
      compositeBase +
      `\n    - shell: bash\n      run: |\n        TOKEN="\${${PACKAGES_ENV_VAR}:-\${{ github.token }}}"\n        echo "//npm.pkg.github.com/:_authToken=\${TOKEN}" >> ~/.npmrc\n`;
    const compositeNew =
      compositeSilentFallback.replace(
        'echo "//npm.pkg.github.com',
        'echo "::warning title=GitHub Packages auth::falling back"\n        echo "//npm.pkg.github.com',
      );
    expect(
      selectsPackagesTokenWithFallback(compositeBase),
      'a setup action that points npm at GitHub Packages but binds no credential must be REJECTED',
    ).toBe(false);
    expect(
      selectsPackagesTokenWithFallback(compositeOldModel),
      'the OLD model — auth hardcoded to github.token — cannot read an unlinked package ' +
        'and must be REJECTED',
    ).toBe(false);
    expect(
      selectsPackagesTokenWithFallback(compositeSilentFallback),
      'a fallback that does not ::warning masks a broken org secret behind a green tick — ' +
        'the exact failure this plan exists to remove — and must be REJECTED',
    ).toBe(false);
    // The wrong-file shape: everything above is correct — org secret, fallback, warning —
    // but the credential lands in ~/.npmrc, which pnpm never reads once setup-node's
    // registry-url has redirected the userconfig. This SHIPPED, and only a freshly
    // scaffolded repo caught it: 424 public packages installed, then every private
    // @galanov-and-co/* tarball 401'd.
    expect(
      selectsPackagesTokenWithFallback(compositeNew),
      'a composite that writes the credential to ~/.npmrc authenticates NOTHING — ' +
        'setup-node registry-url redirects the userconfig to NPM_CONFIG_USERCONFIG — ' +
        'and must be REJECTED',
    ).toBe(false);

    // Right file, but a bare `echo >>`: setup-node's npmrc has no trailing newline, so this
    // splices the token onto the end of its last line — corrupting the scoped registry AND
    // leaving the ${NODE_AUTH_TOKEN} placeholder as the only credential. This is the shape
    // that actually shipped and 401'd.
    const compositeSplicedLine = compositeNew.replace(
      'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> ~/.npmrc',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"\n        ' +
        'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> "$NPMRC_PATH"',
    );
    expect(
      selectsPackagesTokenWithFallback(compositeSplicedLine),
      'appending with `echo` splices the credential onto setup-node\'s unterminated last ' +
        'line — the placeholder stays the effective token and every private tarball 401s — ' +
        'so it must be REJECTED',
    ).toBe(false);

    const compositeCorrect = compositeNew.replace(
      'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> ~/.npmrc',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"\n        ' +
        "printf '\\n//npm.pkg.github.com/:_authToken=%s\\n' \"$TOKEN\" >> \"$NPMRC_PATH\"",
    );
    expect(selectsPackagesTokenWithFallback(compositeCorrect)).toBe(true);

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
