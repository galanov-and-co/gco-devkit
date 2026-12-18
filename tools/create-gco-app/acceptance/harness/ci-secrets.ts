/**
 * The secrets-management convention (`portfolio/rules/secrets.md` §4) expressed as
 * predicates over devkit's own `.github/**` — reusable workflows and composite
 * actions — plus the constants that convention pins by name.
 *
 * WHY THIS IS A SHARED MODULE. These helpers were file-local to
 * `structure-ci-born-compliance.acceptance.test.ts` and three files now need them:
 * that test (against generated scaffolds), `devkit-ci-secrets.unit.test.ts`
 * (against `DEVKIT_ROOT` alone, in the default `pnpm test`), and
 * `devkit-reusable-workflow-contract.unit.test.ts`, which derives the list of
 * INSTALLING reusables from disk instead of restating it as a literal. Two
 * copies of a predicate drift; one does not.
 *
 * It is deliberately a LEAF: `node:fs`, `node:path`, `yaml`, `./devkit-root.js`
 * and `./workflows.js` — nothing that reaches `generate.ts`, `capabilities.ts`,
 * `shared-scaffolds.ts` or `live-stack.ts`, because its consumers run under the
 * default config, which sets no `GCO_ACCEPTANCE_CAPS` and builds no fixture.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT, PACKAGE_ROOT } from './devkit-root.js';
import type { WorkflowCallInterface } from './reusable-contract.js';
import { jobRoutings } from './runner-class.js';
import { isDevkitAction, resolveReusable } from './workflows.js';

// ─── The convention, as data ─────────────────────────────────────────────────

/**
 * The organization secrets a scaffolded repo's workflows may consume, under their full names
 * (`portfolio/rules/secrets.md` §7), from those the registry (`infra/overview/shared-config-and-secrets.md`) lists.
 * `GH__CI__ORG_BOT_PRIVATE_KEY` is the GCO App's key, from which `common/renovate.yml` mints Renovate's token, and
 * `gco-release.yml` and `gco-check-overrides.yml` receive it through the caller's `secrets: inherit`. The Renovate
 * and release-please PATs it replaced are named by no scaffolded file.
 * Each is ONE organization secret; a scaffolded repo consumes it BY NAME
 * and never holds a duplicate.
 *
 * `CLOUDFLARE__CI__WORKERS_RW_TOKEN` is shared only with the repositories selected for it, so a newly scaffolded
 * repository that deploys Workers joins that list (gco-infra's `ansible/vars/ci-secrets.yml`) before its first deploy.
 */
export const SHARED_SECRETS = [
  'CLOUDFLARE__CI__WORKERS_RW_TOKEN',
  'EXPO__CI__RW_TOKEN',
  'SENTRY__CI__RW_TOKEN',
  'GH__CI__ORG_BOT_PRIVATE_KEY',
  'GOOGLE__CI__PSI_R_TOKEN',
  'GH__CI__LIGHTHOUSE_CI_TOKEN',
  'GH__CI__PACKAGES_R_TOKEN',
] as const;

/** The built-in Actions token — auto-provided, never a stored/managed secret. */
export const BUILTIN_TOKEN = 'GITHUB_TOKEN';

/**
 * The organization secret that authenticates a read of a private `@galanov-and-co/*`
 * package from any repository other than the one that published it — npm
 * (`npm.pkg.github.com`) and container (`ghcr.io`) alike. A classic PAT with
 * `read:packages`. The packages are linked to gco-devkit, so a calling repository's
 * built-in token cannot read them; gco-devkit's own CI reads them with its built-in
 * token (`devkitOwnCiReadsWithBuiltinToken`).
 */
export const PACKAGES_SECRET = 'GH__CI__PACKAGES_R_TOKEN';

/**
 * The env var the reusables map `GH__CI__PACKAGES_R_TOKEN` to at workflow level, and
 * the name `setup-node-pnpm` reads from the inherited job environment. A
 * composite action cannot read the `secrets` context but does inherit the job's
 * env — this indirection IS the transport, so its name is a contract.
 */
export const PACKAGES_ENV_VAR = 'GH_PACKAGES_TOKEN';

/**
 * The reusables a caller may still declare `packages: read` for: each reads a ghcr.io
 * image the CALLING REPO ITSELF published (the deploy door's digest reads in the
 * staging deploy). That image is repo-linked, so the built-in token legitimately
 * reads it — no org secret needed, and no gco-devkit package involved. The production
 * deploy is not one: its caller declares `packages: write` to move `prod`, a publish
 * scope (b3) exempts on its own.
 */
export const REPO_LINKED_GHCR_REUSABLES = ['gco-release-deploy-staging.yml'] as const;

/** Public config that must NEVER travel as `secrets.*` (`portfolio/rules/secrets.md` §2). */
export const PUBLIC_CONFIG = ['SENTRY_ORG', 'SENTRY_PROJECT'] as const;

/**
 * Literal shapes of a real credential. A match in an emitted workflow means a
 * VALUE was committed — property (e). (`ghp_`/`gho_`/`ghs_`/`ghu_` = GitHub
 * tokens, `github_pat_` = fine-grained PAT, `sk-` = Sentry/OpenAI-style key,
 * `xox?-` = Slack, `AKIA` = AWS, plus any PEM private key block.)
 */
export const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bgh[posu]_[A-Za-z0-9]{16,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk-[A-Za-z0-9]{16,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

// ─── Pure helpers ────────────────────────────────────────────────────────────

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** Every `secrets.<NAME>` referenced in a workflow's raw text. */
export function secretRefs(text: string): string[] {
  return [...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]!);
}

/**
 * Whether a workflow's raw text reads a secret its caller must pass: a `secrets.<NAME>` other than
 * the built-in token, or a computed `secrets[...]` index (the deploy door's secrets are named by an
 * environment variable, so their names appear nowhere in the text).
 */
export function readsCallerSecrets(text: string): boolean {
  return secretRefs(text).some((n) => n !== BUILTIN_TOKEN) || /\bsecrets\[/.test(text);
}

/** Every `vars.<NAME>` referenced in a workflow's raw text. */
export function varRefs(text: string): string[] {
  return [...text.matchAll(/vars\.([A-Z0-9_]+)/g)].map((m) => m[1]!);
}

/**
 * True when a `permissions:` map grants packages read (a `write` scope subsumes
 * read, so `packages: write` satisfies the requirement too).
 */
export function grantsPackagesRead(perms: unknown): boolean {
  const map = asRecord(perms);
  const scope = map?.['packages'];
  return scope === 'read' || scope === 'write';
}

/**
 * A caller's EFFECTIVE permissions for one job: a job-level `permissions:`
 * overrides the workflow-level block.
 */
export function effectivePermissions(doc: unknown, jobKey: string): unknown {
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
export function installsPrivateNpmPackages(text: string): boolean {
  const code = withoutYamlComments(text);
  // `node ci-install.mjs` is devkit's own CI install wrapper, which runs `pnpm install`.
  return code.includes('pnpm install') || /\bnode\s+(?:\.\/)?ci-install\.mjs\b/.test(code);
}

/**
 * Blank out YAML comments, preserving line structure.
 *
 * WITHOUT THIS THE PREDICATE ABOVE IS A SUBSTRING MATCH OVER PROSE, and it
 * measurably reads the opposite of the truth: both
 * `.github/workflows/gco-mobile-expo-adoptable.yml` and
 * `.github/actions/expo-adoptable/action.yml` contain the phrase `pnpm install`
 * exactly once each, inside a comment explaining that they run NO install and
 * therefore need no registry credential. The notifier was classified as an
 * installer on the strength of a sentence saying it is not one — and then
 * required to declare a secret it must never receive, which is the wrong
 * direction for a suite whose whole subject is keeping credential scope minimal.
 *
 * A `#` opens a comment at the start of a token or after whitespace, and this
 * does not model quoting — a `#` inside a quoted scalar is treated as a comment
 * too. That is deliberately the SAFE direction here: the predicate is looking for
 * a literal command in a `run:` block, and no such command hides inside a quoted
 * string carrying a `#`. Erring the other way — the old behaviour — is what
 * over-grants.
 */
function withoutYamlComments(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const at = line.search(/(?:^|\s)#/);
      return at === -1 ? line : line.slice(0, at);
    })
    .join('\n');
}

/**
 * A LITERAL organization-namespaced container image (`ghcr.io/galanov-and-co/vrt-runner`).
 * Linked to gco-devkit exactly like the npm packages, so a calling repository's built-in
 * token cannot read it. Contrast `ghcr.io/${{ github.repository }}/…`, which
 * names an image the CALLING REPO itself published — repo-linked, and readable
 * with the built-in token.
 */
export const PRIVATE_GHCR_IMAGE = /ghcr\.io\/galanov-and-co\/[a-z0-9._-]+/;

/** Does this workflow PUBLISH to GHCR? `packages: write` is the marker. */
export function declaresPackagesWrite(text: string): boolean {
  return /^\s*packages:\s*write\s*$/m.test(text);
}

/**
 * Does this file log in to ghcr.io in order to PULL a private
 * `galanov-and-co/*` image (the vrt-runner)? Three exclusions, each principled:
 *
 *   - no `docker/login-action` → not a credentialed pull at all.
 *     `ghcr.io/google/osv-scanner` is PUBLIC, so a bare `ghcr.io` mention is not
 *     enough; matching it would over-demand auth.
 *   - no LITERAL `ghcr.io/galanov-and-co/*` image → the target is
 *     `ghcr.io/${{ github.repository }}/…`, an image the calling repo published.
 *     That is repo-linked, so the built-in token legitimately reads it
 *     (the deploy reusables' digest reads) and no org secret is wanted.
 *   - `packages: write` → this is a PUBLISHER (`gco-publish-docker`,
 *     `gco-release-upload-artifacts`). It PUSHES with the built-in token, and a
 *     `read:packages` PAT could not push if it tried. Forcing the read token on
 *     a publisher would break the release path — the read and write credentials
 *     must not be conflated.
 */
export function pullsPrivateGhcrImage(text: string): boolean {
  return (
    /uses:\s*docker\/login-action/.test(text) &&
    /registry:\s*ghcr\.io/.test(text) &&
    PRIVATE_GHCR_IMAGE.test(text) &&
    !declaresPackagesWrite(text)
  );
}

/** Either route into a private `@galanov-and-co/*` artifact. */
export function readsPrivatePackages(text: string): boolean {
  return installsPrivateNpmPackages(text) || pullsPrivateGhcrImage(text);
}

/**
 * The password a `docker/login-action` against ghcr.io presents. Returns the
 * secret NAME (e.g. `GH__CI__PACKAGES_R_TOKEN`), or `undefined` when there is no such
 * login. Of a `secrets.<FULL> || secrets.<OLD>` pair it returns the full name; the
 * pair itself is held by `devkit-secret-full-names.unit.test.ts`. Kept pure so the negative below can prove it
 * tells a `GITHUB_TOKEN` login apart — the shape that 403s in a reusable, whose calling repository's token
 * reaches no package linked to gco-devkit.
 */
export function ghcrLoginPassword(text: string): string | undefined {
  const m =
    /uses:\s*docker\/login-action[\s\S]{0,200}?registry:\s*ghcr\.io[\s\S]{0,200}?password:\s*\$\{\{\s*secrets\.([A-Z0-9_]+)(?:\s*\|\|\s*secrets\.[A-Z0-9_]+)?\s*\}\}/.exec(
      text,
    );
  return m?.[1];
}

/** Resolve a devkit composite-action `uses:` to its `action.yml` on disk. */
export function resolveDevkitAction(raw: string): string | undefined {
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
 *     it — X then resolves ONLY under `secrets: inherit`, so a caller that omits
 *     `inherit` silently passes nothing.
 * The built-in `GITHUB_TOKEN` is always available to a called workflow, so it
 * never forces inheritance.
 */
const consumesCache = new Map<string, boolean>();

/**
 * Does the target reusable DECLARE `GH__CI__PACKAGES_R_TOKEN` under
 * `on.workflow_call.secrets`?
 *
 * This is the callee half of the transport, and the caller cannot supply it: a
 * caller that maps secrets explicitly can pass only a declared one. Only
 * `secrets: inherit` delivers an undeclared one: every secret the caller can see,
 * and to a job bound to an environment that environment's secrets too
 * (measured by a one-off `secrets: inherit` run in gco-devkit, 2026-11-13). It must be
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
export function declaresPackagesSecret(yamlText: string): boolean {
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
 * silently falls back to `github.token`, and 403s on a package linked to gco-devkit.
 */
export function mapsPackagesEnv(yamlText: string): boolean {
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

export async function reusableReadsPackages(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  if (!file) return false;
  const cached = calleeReadsCache.get(file);
  if (cached !== undefined) return cached;

  let reads = false;
  try {
    const text = await readFile(file, 'utf-8');
    reads = readsPrivatePackages(text);
    if (!reads) {
      // The install may hide in a devkit composite action (e.g. build-website,
      // which is how gco-website-vrt-baselines installs without a direct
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
          // Unresolved action — `structure-ci-command-mapping`'s concern, not ours.
        }
      }
    }
  } catch {
    reads = false;
  }
  calleeReadsCache.set(file, reads);
  return reads;
}

export async function reusableDeclaresPackagesSecret(ref: string): Promise<boolean> {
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
export async function reusableMapsPackagesEnv(ref: string): Promise<boolean> {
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
 *     is precisely the failure to avoid: it turns "the org
 *     secret is broken" into a silent green tick, because the surviving
 *     per-package grants let the built-in token succeed anyway.
 */
export function selectsPackagesTokenWithFallback(text: string): boolean {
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
export function writesCredentialWherePnpmReadsIt(text: string): boolean {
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
export function appendsNewlineSafely(text: string): boolean {
  return /printf\s+'\\n\/\/npm\.pkg\.github\.com\/:_authToken=%s\\n'/.test(text);
}

export async function registryAuthIsWired(): Promise<boolean> {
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

/** gco-devkit's own triggered workflows that install its packages or pull its image. */
export const DEVKIT_OWN_PACKAGE_READERS = ['devkit-ci.yml', 'devkit-acceptance-nightly.yml'] as const;

const AUTH_STEP = 'Authenticate to GitHub Packages (npm)';

/**
 * How gco-devkit's OWN CI reads the packages it publishes, as a list of problems (empty when it holds).
 *
 * Every `@galanov-and-co/*` package and the `vrt-runner` image are published from gco-devkit and linked to it,
 * so the built-in token reads them in any job that grants `packages: read`. These workflows use no
 * organization package token at all, which keeps them working on a repository no organization secret reaches.
 * Each must:
 *   - name no `GH__CI__PACKAGES_R_TOKEN`;
 *   - write `${{ github.token }}` in every registry auth step, to the job-owned userconfig with a
 *     leading-newline printf (`writesCredentialWherePnpmReadsIt`), in a job that grants `packages: read`;
 *   - log in to ghcr.io with `secrets.GITHUB_TOKEN`, in a job that grants `packages: read`.
 *
 * The file is the npm userconfig's only writer for the nested `pnpm install` a scaffolder test spawns
 * four processes down: `${NPM_CONFIG_USERCONFIG:-${RUNNER_TEMP}/.npmrc}` and its export to `$GITHUB_ENV`,
 * never `$HOME/.npmrc`, which the self-hosted fleet's credential reclaim deletes.
 */
export function devkitOwnCiPackageReadProblems(file: string, text: string): string[] {
  const problems: string[] = [];
  if (text.includes(PACKAGES_SECRET)) problems.push(`${file} names ${PACKAGES_SECRET}`);
  if (!writesCredentialWherePnpmReadsIt(text)) {
    problems.push(`${file} does not write the credential to the userconfig with a leading-newline printf`);
  }
  const doc = asRecord(parseYaml(text));
  const jobs = asRecord(doc?.['jobs']) ?? {};
  let authSteps = 0;
  for (const [jobKey, job] of Object.entries(jobs)) {
    const steps = asRecord(job)?.['steps'];
    if (!Array.isArray(steps)) continue;
    const readsPackages = grantsPackagesRead(effectivePermissions(doc, jobKey));
    for (const raw of steps) {
      const step = asRecord(raw);
      if (!step) continue;
      if (step['name'] === AUTH_STEP) {
        authSteps += 1;
        const token = asRecord(step['env'])?.['TOKEN'];
        if (token !== '${{ github.token }}') {
          problems.push(`${file}#${jobKey}: the auth step's TOKEN is not \${{ github.token }}`);
        }
        if (!readsPackages) problems.push(`${file}#${jobKey}: writes the registry credential without packages: read`);
      }
      const uses = step['uses'];
      const withs = asRecord(step['with']);
      if (typeof uses === 'string' && uses.startsWith('docker/login-action') && withs?.['registry'] === 'ghcr.io') {
        if (withs['password'] !== '${{ secrets.GITHUB_TOKEN }}') {
          problems.push(`${file}#${jobKey}: logs in to ghcr.io with something other than secrets.GITHUB_TOKEN`);
        }
        if (!readsPackages) problems.push(`${file}#${jobKey}: logs in to ghcr.io without packages: read`);
      }
    }
  }
  if (authSteps === 0) problems.push(`${file} has no "${AUTH_STEP}" step`);
  return problems;
}

/** `devkitOwnCiPackageReadProblems` over every file of `DEVKIT_OWN_PACKAGE_READERS`. */
export async function devkitOwnCiReadsWithBuiltinToken(): Promise<string[]> {
  const problems: string[] = [];
  for (const file of DEVKIT_OWN_PACKAGE_READERS) {
    const text = await readFile(path.join(DEVKIT_ROOT, '.github/workflows', file), 'utf-8');
    problems.push(...devkitOwnCiPackageReadProblems(file, text));
  }
  return problems;
}

/**
 * May ANY job of this reusable run on a SELF-HOSTED runner?
 *
 * This is the predicate `portfolio/rules/secrets.md` §4 and
 * `portfolio/rules/devops/cicd.md` §7 turn on, and it is the reason the transport is
 * not one uniform rule for every caller. A job on a fleet route
 * (`${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}`) lands on a
 * self-hosted host whenever that variable is set, as it is today, so the
 * caller MUST map each consumed secret explicitly. `secrets:
 * inherit` delivers every UNDECLARED organization secret as well, and the
 * reusable's `runs-on` bounds nothing: the caller's `secrets:` block is the only
 * thing that does.
 *
 * A reusable whose every job is a literal hosted label may still be inherited
 * into (§4 permits it, and requires it where the reusable consumes a secret).
 *
 * Pure `jobRoutings` classification, not a text match: it refuses a non-scalar
 * `runs-on` rather than silently reading it as hosted.
 */
export function mayRunSelfHosted(file: string, yamlText: string): boolean {
  const { routings, problems } = jobRoutings(file, parseYaml(yamlText));
  // An unclassifiable `runs-on` is outside the four-route contract; treat it as
  // possibly self-hosted rather than waving the caller through.
  if (problems.length > 0) return true;
  return routings.some((r) => r.route !== 'HOSTED');
}

const selfHostedCache = new Map<string, boolean>();

/**
 * `mayRunSelfHosted` for a devkit reusable `uses:` ref, resolved off disk.
 *
 * TWO FAILURE MODES, AND THEY ARE NOT THE SAME — what separates them is whether
 * the answer is KNOWN or merely UNAVAILABLE:
 *
 *   - `resolveReusable` returns `undefined` ONLY for a ref that is not a devkit
 *     reusable at all (a third-party `uses:`, an `actions/…` step, a local `./`
 *     ref). "Not on a devkit fleet route" is then a correct, KNOWN answer rather
 *     than a guess, so `false` is right and this must NOT throw: a caller of a
 *     third-party reusable is legitimate and owes no devkit route analysis.
 *
 *   - A read or parse failure is the opposite: the ref IS a devkit reusable and
 *     its routes could not be determined. `resolveReusable` only joins a path —
 *     it never stats it — so a renamed or moved `gco-*.yml` lands here.
 *     Returning `false` would report "this callee is hosted-only", concluding
 *     SAFE from COULD-NOT-TELL, and would silently turn every route-conditional
 *     secret-transport assertion into a no-op while the suite stayed green.
 *     That is precisely the vacuous-pass shape this suite exists to catch, so it
 *     THROWS.
 *
 * A full structure run is backstopped by `structure-ci-command-mapping`'s "every reusable
 * `uses:` resolved to a real file", but a filtered single-file run — which
 * `devkit/how-to/update-acceptance-suite.md` treats as normal practice — has no
 * such sibling. The loud failure therefore has to live here.
 */
export async function reusableMayRunSelfHosted(ref: string): Promise<boolean> {
  const file = resolveReusable(ref);
  // Known answer, not an unknown: this ref is not a devkit reusable. See above.
  if (!file) return false;
  const cached = selfHostedCache.get(file);
  if (cached !== undefined) return cached;

  let text: string;
  try {
    text = await readFile(file, 'utf-8');
  } catch (cause) {
    throw new Error(
      `cannot determine runner routes for '${ref}': ${file} is unreadable. A devkit ` +
        'reusable that does not resolve on disk is a defect (renamed, moved, or a bad ' +
        'ref); refusing to report it as hosted-only, which would silently disable the ' +
        'route-conditional secret-transport assertions (portfolio/rules/secrets.md §4).',
      { cause },
    );
  }
  // A parse failure is equally "could not tell", so it throws too — wrapped
  // rather than propagated raw, because `parseYaml`'s own error names neither
  // the ref nor the file and this is the only site that knows both.
  let selfHosted: boolean;
  try {
    selfHosted = mayRunSelfHosted(file, text);
  } catch (cause) {
    throw new Error(
      `cannot determine runner routes for '${ref}': ${file} did not parse as a workflow. ` +
        'Refusing to report it as hosted-only for the same reason an unreadable file is ' +
        'refused — a route that cannot be read is not a route that is safe.',
      { cause },
    );
  }
  selfHostedCache.set(file, selfHosted);
  return selfHosted;
}

export async function reusableConsumesSecrets(ref: string): Promise<boolean> {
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
    consumes = Object.keys(declared ?? {}).length > 0 || readsCallerSecrets(text);
  } catch {
    consumes = false;
  }
  consumesCache.set(file, consumes);
  return consumes;
}

/** One secret a reusable declares under `on.workflow_call.secrets`. */
export interface DeclaredSecret {
  readonly name: string;
  readonly required: boolean;
}

/**
 * The secrets a reusable declares, each with its `required` flag, from its
 * parsed `on.workflow_call` interface (`extractInterface` / `interfaceFor`).
 * An unresolved callee or one that declares no secrets gives `[]`.
 */
export function declaredSecretsOf(
  iface: WorkflowCallInterface | undefined,
): DeclaredSecret[] {
  return [...(iface?.secrets?.entries() ?? [])].map(([name, spec]) => ({
    name,
    required: spec.required,
  }));
}

/**
 * What is wrong with a caller's explicit `secrets:` map into a reusable, as
 * messages. Two rules: every name the callee declares `required` is mapped, and
 * no name the callee does not declare is mapped. A declared OPTIONAL secret the
 * caller has no value for stays unmapped (`portfolio/rules/secrets.md` §4 —
 * `gco-e2e-ci.yml`'s `AUTH_SECRET`), so "declared" is not the list to require.
 */
export function secretsMapProblems(input: {
  readonly declared: readonly DeclaredSecret[];
  readonly mapped: ReadonlySet<string>;
}): string[] {
  const { declared, mapped } = input;
  const names = new Set(declared.map((s) => s.name));
  const missing = declared
    .filter((s) => s.required && !mapped.has(s.name))
    .map((s) => s.name);
  const extra = [...mapped].filter((n) => !names.has(n));
  return [
    ...missing.map((n) => `declared secret '${n}' is not mapped`),
    ...extra.map((n) => `maps '${n}', which the callee does not declare`),
  ];
}
// ─── Deriving the INSTALLING set from disk ───────────────────────────────────

/**
 * Where the scaffolder's emitted workflows come from. Every `gco-*.yml@` ref a
 * generated repo can carry originates in one of these templates — verified: the
 * only other occurrences in the package are inside test files.
 */
const WORKFLOW_TEMPLATE_DIR = path.join(
  PACKAGE_ROOT,
  'templates',
  '.github',
  'workflows',
);

/** Any `gco-<name>.yml@<ref>` mention. Basenames, so a ref's `@v1` is dropped. */
const EMITTED_REUSABLE_RE = /(gco-[a-z0-9-]+\.ya?ml)@/g;

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

/**
 * Every devkit reusable the SCAFFOLDER can emit a caller for, read off its
 * workflow templates — sorted basenames, e.g. `gco-workers-ci.yml`.
 *
 * Read from the TEMPLATES rather than from a generated scaffold on purpose: it
 * needs no scaffold (so the assertions built on it run in the default
 * `pnpm test`), and it is a deliberate over-approximation — a ref emitted only
 * under a rare conditional still counts, which is the safe direction for a
 * "does every one of these declare the token?" check.
 */
export async function scaffoldEmittableReusables(): Promise<string[]> {
  const found = new Set<string>();
  for (const file of await walk(WORKFLOW_TEMPLATE_DIR)) {
    const text = await readFile(file, 'utf-8');
    for (const m of text.matchAll(EMITTED_REUSABLE_RE)) found.add(m[1]!);
  }
  return [...found].sort();
}

/** The `@v1` ref for a devkit reusable basename. */
export function devkitReusableRef(basename: string): string {
  return `galanov-and-co/gco-devkit/.github/workflows/${basename}@v1`;
}

/**
 * The reusables a scaffolded repo can reach that read a private
 * `@galanov-and-co/*` artifact — npm or GHCR, directly or through a devkit
 * composite action. Every one of them must declare `GH__CI__PACKAGES_R_TOKEN`, or a
 * caller that maps secrets explicitly cannot pass it.
 *
 * DERIVED, never listed. A literal array made the count that guards it a
 * tautology — `expect(list.length).toBe(13)` against a 13-element literal
 * cannot fail. Both halves of this come off disk: which reusables the
 * scaffolder emits callers for (its templates), and which of those install
 * (`reusableReadsPackages`, which walks into composite actions).
 *
 * Reachability, not the `packages: write` publisher rule, is what excludes
 * `gco-publish-npm.yml`: it runs `pnpm install --frozen-lockfile`, but no
 * scaffolded workflow calls it — only devkit's own `devkit-release.yml` and
 * `devkit-publish-manual.yml`, and gco-iam's hand-written `release.yml` and
 * `publish-npm-manual.yml`. It declares `GH__CI__PACKAGES_R_TOKEN` for those gco-iam
 * callers and uses it as the registry credential in its install step only; the
 * workflow-level mapping still places `GH_PACKAGES_TOKEN` in every step's
 * environment (`devkit-publish-npm-read-token.unit.test.ts`). A publisher rule would also drop
 * `gco-release-upload-artifacts.yml`, which IS scaffold-reachable and DOES need
 * the token.
 */
export async function installingReusables(): Promise<string[]> {
  const emittable = await scaffoldEmittableReusables();
  const installing: string[] = [];
  for (const basename of emittable) {
    if (await reusableReadsPackages(devkitReusableRef(basename))) {
      installing.push(basename);
    }
  }
  return installing;
}
