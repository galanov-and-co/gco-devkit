/**
 * structure structural — the scaffolder emits BORN-COMPLIANT CI workflows
 * (secrets-management plan, Phase 4.5).
 *
 * The portfolio convention (`portfolio/rules/secrets.md` §4) binds every generated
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
 *      secret locally: no `on.workflow_call.secrets` naming one, and no explicit
 *      `secrets:` mapping into an ALL-HOSTED reusable. A mapping into a
 *      FLEET-ROUTED reusable is the by-name reference §4 mandates, not a
 *      redefinition — see (d).
 *  (b) PACKAGE AUTH IS THE ORGANIZATION SECRET — `@galanov-and-co/*` packages are
 *      unlinked (`repository: null`), so the built-in `GITHUB_TOKEN` — scoped to
 *      its own repo — cannot read them at any permission level. Auth is the
 *      organization secret `GH__CI__PACKAGES_R_TOKEN` (a classic `read:packages` PAT),
 *      and it reaches the install by ONE chain: the thin caller DELIVERS it (by
 *      the transport (d) assigns — an explicit map or `inherit`), the reusable
 *      declares it and maps it at workflow-level `env:` as `GH_PACKAGES_TOKEN`,
 *      and `setup-node-pnpm` reads that from the job env (a composite cannot read
 *      the `secrets` context). Three sub-properties:
 *        (b1) npm install — a caller whose reachable reusable declares
 *             `GH__CI__PACKAGES_R_TOKEN` MUST deliver it, and that reusable MUST map
 *             it at workflow-level `env:`.
 *        (b2) private GHCR pull — a `docker/login-action` against ghcr.io that
 *             pulls a `galanov-and-co/*` image (the vrt-runner) MUST authenticate
 *             with `secrets.GH__CI__PACKAGES_R_TOKEN`, never `secrets.GITHUB_TOKEN`:
 *             that image is unlinked too, so it is the same failure in the other
 *             registry.
 *        (b3) `packages: read` is now a FAILURE almost everywhere. Exactly one
 *             legitimate case survives: a job that reads a REPO-LINKED ghcr.io
 *             image the calling repo itself published (a deploy reusable in
 *             `REPO_LINKED_GHCR_REUSABLES`), where the built-in token really does work.
 *             Anywhere else the scope authorizes nothing and violates least
 *             privilege (`portfolio/rules/devops/cicd.md` §7).
 *  (c) PUBLIC CONFIG IS NOT A SECRET — `SENTRY_ORG` / `SENTRY_PROJECT` (and the
 *      other public-config vars) NEVER appear as `secrets.*`. They are public
 *      config (`portfolio/rules/secrets.md` §2) and reach the mobile deploy reusable
 *      as INPUTS fed from repo `vars.*`.
 *  (d) SECRET TRANSPORT IS ROUTE-CONDITIONAL — `portfolio/rules/secrets.md` §4 and
 *      `portfolio/rules/devops/cicd.md` §7 make the caller's transport depend on where
 *      the CALLEE's jobs run, not on the caller:
 *        - any job of the callee on a fleet route
 *          (`${{ vars.GCO_RUNNER || 'ubuntu-24.04-arm' }}`) may
 *          land on a self-hosted host, so the caller MUST map explicitly, one
 *          line per secret it supplies — every secret the callee declares
 *          `required`, and no undeclared one — and MUST NOT inherit. A declared
 *          optional secret the caller has no value for stays unmapped.
 *          `secrets: inherit` also delivers UNDECLARED organization secrets, and
 *          the callee's `runs-on` bounds nothing — the caller's `secrets:` block
 *          is the only bound.
 *        - every job on a literal `ubuntu-latest` AND the callee consumes a
 *          secret → `secrets: inherit`, never an explicit map.
 *        - the callee consumes NO secret → no `secrets:` block at all
 *          (`go/ci.yml` → `gco-go-ci.yml` is the in-tree precedent).
 *  (e) NO VALUES — no emitted workflow contains a secret value.
 *
 * No-op guard (§6.4): every property is asserted over a set first proven
 * NON-EMPTY — workflows found, reusable-caller jobs found, packages-installing
 * workflows found, shared secrets referenced by name. A scaffold that emitted
 * zero workflows would fail here rather than pass vacuously.
 *
 * SCOPE — this file is the SCAFFOLD-facing half only: every assertion runs
 * against the workflows a GENERATED repo emits. The devkit-facing half — (b2)'s
 * ghcr.io logins in devkit's own reusables, and the pure negatives that prove
 * each predicate rejects the violation it claims to catch — reads `DEVKIT_ROOT`
 * and inlined fixtures, never a scaffold, and lives in
 * `devkit-ci-secrets.unit.test.ts` so the default `pnpm test` gates it. The
 * predicates themselves live once, in `harness/ci-secrets.ts`.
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
  isDevkitReusableWorkflow,
  resolveReusable,
  type GeneratedScaffold,
} from '../harness/index.js';
// The convention's predicates and pinned names. Shared with
// `devkit-ci-secrets.unit.test.ts`, which asserts the same convention against
// devkit's own `.github/**` — one copy, so the two cannot drift apart.
import {
  BUILTIN_TOKEN,
  PACKAGES_ENV_VAR,
  PACKAGES_SECRET,
  PUBLIC_CONFIG,
  REPO_LINKED_GHCR_REUSABLES,
  SECRET_VALUE_PATTERNS,
  SHARED_SECRETS,
  asRecord,
  declaredSecretsOf,
  effectivePermissions,
  grantsPackagesRead,
  readsPrivatePackages,
  registryAuthIsWired,
  resolveDevkitAction,
  reusableConsumesSecrets,
  reusableDeclaresPackagesSecret,
  reusableMapsPackagesEnv,
  reusableMayRunSelfHosted,
  reusableReadsPackages,
  secretRefs,
  secretsMapProblems,
  varRefs,
  type DeclaredSecret,
} from '../harness/ci-secrets.js';
import { interfaceFor } from '../harness/reusable-contract.js';

/** The scenarios whose emitted CI covers the full secret/permission surface. */
const SCENARIO_SLUGS = [
  'frontend-only',
  'single-worker',
  'mobile-only',
  'full-stack',
] as const;

/**
 * Optional secrets a caller must still deliver, keyed by caller. Row
 * (d) leg 2 requires only the secrets a callee declares `required`; these are
 * declared optional (`required: false`), yet the scaffold has a value for each,
 * so dropping the line would silently degrade the job. Data, not a scanner:
 * each row names one template caller, the files it emits, its callee and the
 * optional secrets it must deliver, by an explicit line or by `secrets: inherit`.
 * `GH__CI__PACKAGES_R_TOKEN` is not listed — (b1) owns it.
 * ORCHESTRATOR ruling, pending owner confirmation (gco-devkit#558).
 */
const PINNED_OPTIONAL_MAPPINGS: readonly {
  readonly caller: string;
  readonly emitted: RegExp;
  readonly callee: string;
  readonly secrets: readonly string[];
}[] = [
  {
    caller: 'frontend/ci.yml',
    emitted: /^frontend-.+-ci\.yml$/,
    callee: 'gco-frontend-ci.yml',
    secrets: ['GH__CI__LIGHTHOUSE_CI_TOKEN'],
  },
  {
    caller: 'frontend/psi.yml',
    emitted: /^frontend-.+-psi\.yml$/,
    callee: 'gco-frontend-psi.yml',
    secrets: ['GOOGLE__CI__PSI_R_TOKEN'],
  },
];

/** The caller jobs a pinned row applies to: its emitted file, calling its callee. */
function pinnedJobs(
  wfs: readonly EmittedWorkflow[],
  pin: (typeof PINNED_OPTIONAL_MAPPINGS)[number],
): { file: string; job: ReusableCallerJob }[] {
  return wfs
    .filter((w) => pin.emitted.test(w.file))
    .flatMap((w) =>
      w.reusableJobs
        .filter((j) => j.ref.includes(`/${pin.callee}@`))
        .map((j) => ({ file: w.file, job: j })),
    );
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
  /** True when the TARGET reusable declares `GH__CI__PACKAGES_R_TOKEN`. */
  readonly calleeDeclaresPackagesSecret: boolean;
  /** True when the TARGET reusable maps it at workflow-level `env:`. */
  readonly calleeMapsPackagesEnv: boolean;
  /** True when ANY job of the TARGET reusable sits on a fleet route. */
  readonly calleeMayRunSelfHosted: boolean;
  /** Secrets the TARGET reusable declares under `on.workflow_call.secrets`. */
  readonly calleeDeclaredSecrets: readonly DeclaredSecret[];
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
        calleeMayRunSelfHosted: await reusableMayRunSelfHosted(ref),
        calleeDeclaredSecrets: declaredSecretsOf(await interfaceFor(ref)),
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
        // A ref that does not resolve on disk is `structure-ci-command-mapping`'s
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

describe('structure — scaffolded CI is born compliant with the secrets convention [structure]', () => {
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

  it('no-op guard — every pinned optional mapping matches a caller job in some scenario', () => {
    expect(
      PINNED_OPTIONAL_MAPPINGS.length,
      'PINNED_OPTIONAL_MAPPINGS is empty — leg 2b of (d) would be vacuous',
    ).toBeGreaterThan(0);
    for (const pin of PINNED_OPTIONAL_MAPPINGS) {
      expect(
        pin.secrets.length,
        `${pin.caller}: pins no secret — its row in PINNED_OPTIONAL_MAPPINGS guards nothing`,
      ).toBeGreaterThan(0);
      const matched = pinnedJobs(all(), pin);
      expect(
        matched.length,
        `no scenario emits a ${pin.caller} caller of ${pin.callee} — its pinned ` +
          'optional mapping in (d) would be vacuous',
      ).toBeGreaterThan(0);
      // Keep the table honest against callee edits: a pinned secret must still
      // be declared, and optional — a required one is leg 2's, not 2b's.
      for (const { job } of matched) {
        for (const name of pin.secrets) {
          expect(
            job.calleeDeclaredSecrets.find((s) => s.name === name),
            `${pin.callee} no longer declares '${name}' as an optional secret — update ` +
              'PINNED_OPTIONAL_MAPPINGS',
          ).toEqual({ name, required: false });
        }
      }
    }
  });

  it('no-op guard — shared secrets ARE referenced by name across the scenarios', () => {
    const referenced = new Set(
      all()
        .flatMap((w) => w.secretRefs)
        .filter((n) => (SHARED_SECRETS as readonly string[]).includes(n)),
    );
    // Where the callee is all-hosted the caller inherits, so those names never
    // appear literally in a thin caller; the fleet-routed callers' explicit maps
    // and the direct (non-reusable) workflows still name theirs — proving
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
        // An explicit `secrets:` map into an ALL-HOSTED reusable re-plumbs the
        // shared secret instead of inheriting it. Against a FLEET-ROUTED callee
        // the explicit map is what §4 mandates — it does not redefine the
        // secret, it bounds which ones are delivered to a self-hosted host — so
        // it is not an offender here. Property (d) below asserts it positively.
        ...w.reusableJobs
          .filter(
            (j) =>
              j.secrets instanceof Set &&
              j.secrets.size > 0 &&
              !j.calleeMayRunSelfHosted,
          )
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

      // Half 1 — the CALLEE must DECLARE the secret. A caller that maps secrets
      // explicitly can pass only a declared one; only `secrets: inherit` delivers
      // an undeclared one.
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

      // Half 3 — the CALLER must DELIVER the secret. Two legal transports, and
      // which one is legal is decided by the CALLEE's routes, not by the caller
      // (property (d)): an explicit `GH__CI__PACKAGES_R_TOKEN:` line where any callee
      // job is fleet-routed, `secrets: inherit` where every job is hosted.
      // Neither one present means the secret arrives empty and the install 403s.
      const notDelivered = installingJobs
        .filter(
          ({ job }) =>
            job.secrets !== 'inherit' &&
            !(job.secrets instanceof Set && job.secrets.has(PACKAGES_SECRET)),
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        notDelivered,
        `${slug}: the CALLER reaches a reusable that reads private packages but neither ` +
          `maps ${PACKAGES_SECRET} explicitly nor passes 'secrets: inherit', so it arrives ` +
          `empty and the install 403s: ${notDelivered.join('; ')}`,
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
      // `packages: read` declaration now authorizes nothing — except on a deploy
      // reusable, which reads an image THIS repo published (repo-linked).
      // Anywhere else it is dead scope and violates least privilege
      // (portfolio/rules/devops/cicd.md §7).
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
              REPO_LINKED_GHCR_REUSABLES.some((name) => j.ref.includes(name)),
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
      // portfolio/rules/secrets.md §3. A repo-level secret of the same name SHADOWS
      // the organization one, silently defeating rotate-once-propagate. A
      // scaffolded repo must never declare it as its own `workflow_call`
      // interface and never bind npm auth to any OTHER secret.
      //
      // `GH__CI__PACKAGES_R_TOKEN: ${{ secrets.GH__CI__PACKAGES_R_TOKEN }}` on a
      // fleet-routed caller is NOT a duplicate: it is a by-name REFERENCE to the
      // one organization secret — §3's own prescribed consumption form — and §4
      // mandates it wherever the callee may run self-hosted. Only a mapping into
      // an ALL-HOSTED callee is re-plumbing, which §4 forbids in that case.
      const offenders = (workflows.get(slug) ?? []).flatMap((w) => [
        ...w.declaredCallSecrets
          .filter((n) => n === PACKAGES_SECRET)
          .map((n) => `${w.file}: declares workflow_call secret '${n}'`),
        ...w.reusableJobs
          .filter(
            (j) =>
              j.secrets instanceof Set &&
              j.secrets.has(PACKAGES_SECRET) &&
              !j.calleeMayRunSelfHosted,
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
          `secret (portfolio/rules/secrets.md §3 one-store rule): ${offenders.join('; ')}`,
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
        `${slug}: public config transported as a secret (portfolio/rules/secrets.md §2): ${offenders.join(', ')}`,
      ).toEqual([]);
    });

    // ── (d) the transport each caller owes, decided by the CALLEE's routes ───

    it(`${slug} — (d) secret transport matches the callee's runner routes: explicit map when fleet-routed, 'secrets: inherit' when all-hosted, nothing when it consumes none`, () => {
      const jobs = (workflows.get(slug) ?? []).flatMap((w) =>
        w.reusableJobs.map((j) => ({ file: w.file, job: j })),
      );

      // 1. NEVER `secrets: inherit` into a callee with a fleet-routed job. That
      //    job may execute on a self-hosted host, and `inherit` delivers every
      //    organization secret — including the ones the callee never declared.
      //    (portfolio/rules/secrets.md §4, portfolio/rules/devops/cicd.md §7.)
      const inheritedIntoFleet = jobs
        .filter(
          ({ job }) => job.secrets === 'inherit' && job.calleeMayRunSelfHosted,
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        inheritedIntoFleet,
        `${slug}: 'secrets: inherit' into a reusable whose job may run on a SELF-HOSTED ` +
          `runner — map each secret the caller supplies explicitly instead ` +
          `(portfolio/rules/secrets.md §4, portfolio/rules/devops/cicd.md §7): ` +
          `${inheritedIntoFleet.join('; ')}`,
      ).toEqual([]);

      // 2. A fleet-routed, secret-consuming callee must receive an explicit map
      //    that carries every secret it declares `required` and no name it does
      //    not declare (GitHub rejects those at compile). A declared OPTIONAL
      //    secret the caller has no value for stays unmapped
      //    (portfolio/rules/secrets.md §4: `gco-e2e-ci.yml`'s `AUTH_SECRET`).
      //    Delivery of `GH__CI__PACKAGES_R_TOKEN`, which is optional, is (b1)'s.
      const fleetMapProblems = jobs
        .filter(({ job }) => job.calleeMayRunSelfHosted && job.calleeConsumesSecrets)
        .flatMap(({ file, job }) => {
          const where = `${file}#${job.jobKey} → ${job.ref}`;
          if (!(job.secrets instanceof Set)) {
            return [`${where}: no explicit secrets map (has: ${String(job.secrets)})`];
          }
          return secretsMapProblems({
            declared: job.calleeDeclaredSecrets,
            mapped: job.secrets,
          }).map((problem) => `${where}: ${problem}`);
        });
      expect(
        fleetMapProblems,
        `${slug}: fleet-routed caller's secrets map does not match the callee's declared ` +
          `interface: ${fleetMapProblems.join('; ')}`,
      ).toEqual([]);

      // 2b. The pinned OPTIONAL secrets (PINNED_OPTIONAL_MAPPINGS): leg 2 no
      //     longer requires them, so each caller that supplies one is held to it.
      //     `secrets: inherit` delivers every organization secret, so it counts
      //     as delivering the pinned one; whether inherit is the RIGHT transport
      //     for the callee's routes is legs 1 and 3's call, not this one's.
      const pinnedUnmapped = PINNED_OPTIONAL_MAPPINGS.flatMap((pin) =>
        pinnedJobs(workflows.get(slug) ?? [], pin).flatMap(({ file, job }) =>
          pin.secrets
            .filter(
              (n) =>
                job.secrets !== 'inherit' &&
                !(job.secrets instanceof Set && job.secrets.has(n)),
            )
            .map(
              (n) =>
                `${file}#${job.jobKey} → ${job.ref}: pinned optional secret '${n}' is not mapped`,
            ),
        ),
      );
      expect(
        pinnedUnmapped,
        `${slug}: a caller dropped an optional secret it supplies ` +
          `(PINNED_OPTIONAL_MAPPINGS): ${pinnedUnmapped.join('; ')}`,
      ).toEqual([]);

      // 3. An ALL-HOSTED callee that consumes a secret takes `secrets: inherit`,
      //    never a hand-written map — there the map is the per-repo re-plumbing
      //    the convention removes, and no self-hosted host is in the picture.
      const hostedNotInherited = jobs
        .filter(
          ({ job }) =>
            !job.calleeMayRunSelfHosted &&
            job.calleeConsumesSecrets &&
            job.secrets !== 'inherit',
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        hostedNotInherited,
        `${slug}: all-hosted reusable consumes secrets but the caller does not inherit ` +
          `them: ${hostedNotInherited.join('; ')}`,
      ).toEqual([]);

      // 4. NEVER any secrets block where the callee consumes none. `inherit`
      //    hands over every org secret for nothing; an explicit map into an
      //    undeclared name does not compile (least privilege,
      //    portfolio/rules/devops/cicd.md §7). `go/ci.yml` → `gco-go-ci.yml` is
      //    the precedent: no `secrets:` key at all.
      const gratuitous = jobs
        .filter(
          ({ job }) => job.secrets !== undefined && !job.calleeConsumesSecrets,
        )
        .map(({ file, job }) => `${file}#${job.jobKey} → ${job.ref}`);
      expect(
        gratuitous,
        `${slug}: a secrets block on a caller whose reusable consumes no secret — ` +
          `omit it entirely: ${gratuitous.join('; ')}`,
      ).toEqual([]);

      // No-op guards: this scenario must really exercise BOTH transports, or a
      // leg above is asserted over an empty set and proves nothing.
      expect(
        jobs.filter(({ job }) => job.calleeConsumesSecrets).length,
        `${slug}: no secret-consuming reusable is called — (d) would be vacuous`,
      ).toBeGreaterThan(0);
      expect(
        jobs.filter(
          ({ job }) => job.calleeMayRunSelfHosted && job.calleeConsumesSecrets,
        ).length,
        `${slug}: no fleet-routed secret-consuming reusable is called — legs 1 and 2 ` +
          'would be vacuous',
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
});
