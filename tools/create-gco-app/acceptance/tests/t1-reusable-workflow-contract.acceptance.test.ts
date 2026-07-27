/**
 * T1 structural — scaffolded reusable-workflow calls honour GitHub's caller↔callee
 * contract (flat top-level refs + input/secret interface alignment).
 *
 * A scaffolded thin-caller job (`jobs.<x>.uses: …/gco-<scope>-<action>.yml@v1`)
 * must satisfy the SAME rules GitHub enforces at compile time. Two classes of
 * violation are "valid on disk, rejected by GitHub" — the on-disk harness
 * (`unresolvedReusables`) only checks that a `uses:` resolves to a file, and
 * `actionlint` cannot read a private cross-repo `@v1` reusable to validate its
 * interface. This guard re-implements those compile rules locally against the
 * on-disk reusable (which, for the scaffold, IS this devkit checkout):
 *
 *  1. TOP-LEVEL — every devkit reusable `uses:` is flat (one segment before the
 *     `@ref`, no subdirectory). GitHub: "workflows must be defined at the top
 *     level of the .github/workflows/ directory".
 *  2. INPUTS — every key in the caller's `with:` is a declared `workflow_call`
 *     input, and every `required` input without a `default` is provided.
 *  3. SECRETS — for an explicit `secrets:` block (not `inherit`), every key is a
 *     declared secret and every `required` secret is mapped.
 *
 * No-op guard (§6.4): asserts ≥1 reusable call was inspected (incl. the two
 * mobile reusables), and that interface extraction is real (gco-mobile-deploy's
 * declared inputs/secrets are read back). Negatives prove both the flat check
 * and the interface check reject genuine mismatches. See decisions.md,
 * Decision 6, for why this is a dedicated T1 file.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  isDevkitReusableWorkflow,
  resolveReusable,
  SCENARIOS,
  type GeneratedScaffold,
} from '../harness/index.js';

// ─── Types ────────────────────────────────────────────────────────────────────

/** A reusable workflow's declared `on.workflow_call` contract. */
interface WorkflowCallInterface {
  readonly inputs: Map<string, { required: boolean; hasDefault: boolean }>;
  /** `undefined` = the reusable declares no `secrets:` block at all. */
  readonly secrets?: Map<string, { required: boolean }>;
}

/** One scaffolded thin-caller job that `uses:` a devkit reusable. */
interface ReusableCall {
  readonly callerFile: string;
  readonly jobKey: string;
  readonly ref: string;
  readonly withKeys: Set<string>;
  /** `'inherit'` = `secrets: inherit`; a Set = explicit map; `undefined` = none. */
  readonly secrets: 'inherit' | Set<string> | undefined;
}

// ─── Pure helpers ───────────────────────────────────────────────────────────────

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

function refFilename(ref: string): string {
  return ref.split('@')[0]?.split('/').pop() ?? ref;
}

/**
 * A devkit reusable `uses:` is FLAT iff exactly one segment (the `.yml`/`.yaml`
 * filename) sits between `.github/workflows/` and the `@ref`.
 */
const FLAT_DEVKIT_REUSABLE_RE =
  /^galanov-and-co\/gco-devkit\/\.github\/workflows\/[^/]+\.ya?ml@/;

function isFlatDevkitReusableRef(raw: string): boolean {
  return FLAT_DEVKIT_REUSABLE_RE.test(raw);
}

/** Parse a reusable workflow doc's `on.workflow_call` inputs + secrets. */
function extractInterface(doc: unknown): WorkflowCallInterface {
  const on = asRecord(asRecord(doc)?.['on']);
  const wc = asRecord(on?.['workflow_call']);
  const inputs = new Map<string, { required: boolean; hasDefault: boolean }>();
  const rawInputs = asRecord(wc?.['inputs']);
  if (rawInputs) {
    for (const [name, spec] of Object.entries(rawInputs)) {
      const s = asRecord(spec);
      inputs.set(name, {
        required: s?.['required'] === true,
        hasDefault: s?.['default'] !== undefined,
      });
    }
  }
  let secrets: Map<string, { required: boolean }> | undefined;
  if (wc && 'secrets' in wc) {
    secrets = new Map<string, { required: boolean }>();
    const rawSecrets = asRecord(wc['secrets']);
    if (rawSecrets) {
      for (const [name, spec] of Object.entries(rawSecrets)) {
        secrets.set(name, { required: asRecord(spec)?.['required'] === true });
      }
    }
  }
  return { inputs, secrets };
}

/** GitHub's caller↔callee compile rules, as a list of human-readable problems. */
function validateInterface(
  call: ReusableCall,
  iface: WorkflowCallInterface,
): string[] {
  const problems: string[] = [];
  // 2a. no undeclared input.
  for (const key of call.withKeys) {
    if (!iface.inputs.has(key)) problems.push(`undeclared input '${key}'`);
  }
  // 2b. every required input without a default is provided.
  for (const [name, spec] of iface.inputs) {
    if (spec.required && !spec.hasDefault && !call.withKeys.has(name)) {
      problems.push(`missing required input '${name}'`);
    }
  }
  // 3. explicit secrets (skip `inherit` — cannot be checked statically).
  if (call.secrets && call.secrets !== 'inherit') {
    if (iface.secrets === undefined) {
      for (const key of call.secrets) {
        problems.push(`maps secret '${key}' but reusable declares no secrets`);
      }
    } else {
      for (const key of call.secrets) {
        if (!iface.secrets.has(key)) problems.push(`undeclared secret '${key}'`);
      }
      for (const [name, spec] of iface.secrets) {
        if (spec.required && !call.secrets.has(name)) {
          problems.push(`missing required secret '${name}'`);
        }
      }
    }
  }
  return problems;
}

/** Collect every devkit-reusable caller job from a scaffold's workflows. */
async function reusableCalls(projectDir: string): Promise<ReusableCall[]> {
  const wfDir = path.join(projectDir, '.github', 'workflows');
  let files: string[];
  try {
    files = (await readdir(wfDir)).filter(
      (f) => f.endsWith('.yml') || f.endsWith('.yaml'),
    );
  } catch {
    return [];
  }
  const calls: ReusableCall[] = [];
  for (const file of files.sort()) {
    const doc: unknown = parseYaml(await readFile(path.join(wfDir, file), 'utf-8'));
    const jobs = asRecord(asRecord(doc)?.['jobs']);
    if (!jobs) continue;
    for (const [jobKey, rawJob] of Object.entries(jobs)) {
      const job = asRecord(rawJob);
      const ref = typeof job?.['uses'] === 'string' ? job['uses'] : undefined;
      if (!ref || !isDevkitReusableWorkflow(ref)) continue;
      const withRec = asRecord(job?.['with']);
      const rawSecrets = job?.['secrets'];
      const secrets =
        rawSecrets === 'inherit'
          ? 'inherit'
          : asRecord(rawSecrets)
            ? new Set(Object.keys(asRecord(rawSecrets)!))
            : undefined;
      calls.push({
        callerFile: file,
        jobKey,
        ref,
        withKeys: new Set(withRec ? Object.keys(withRec) : []),
        secrets,
      });
    }
  }
  return calls;
}

// ─── Interface cache ────────────────────────────────────────────────────────────

const interfaceCache = new Map<string, WorkflowCallInterface | undefined>();

/** Resolve a reusable ref to its on-disk declared interface (cached). */
async function interfaceFor(
  ref: string,
): Promise<WorkflowCallInterface | undefined> {
  const file = resolveReusable(ref);
  if (!file) return undefined;
  if (interfaceCache.has(file)) return interfaceCache.get(file);
  let iface: WorkflowCallInterface | undefined;
  try {
    iface = extractInterface(parseYaml(await readFile(file, 'utf-8')));
  } catch {
    // Unresolved on disk — existence is `t1-ci-command-mapping`'s concern.
    iface = undefined;
  }
  interfaceCache.set(file, iface);
  return iface;
}

/** Scenarios whose scaffold ships the extracted mobile thin-callers. */
const MOBILE_SCENARIOS = new Set(['mobile-only', 'full-multi-stack']);

// ─── Suite ──────────────────────────────────────────────────────────────────────

describe('T1 — scaffolded reusable-workflow calls honour the caller↔callee contract (all scenarios) [T1]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();
  const callsBySlug = new Map<string, ReusableCall[]>();
  const flatViolations = new Map<string, string[]>();
  const interfaceViolations = new Map<string, string[]>();

  beforeAll(async () => {
    for (const scenario of SCENARIOS) {
      const scaffold = await generateViaCreate(scenario, {
        generateLockfile: false,
      });
      scaffolds.set(scenario.slug, scaffold);
      const calls = await reusableCalls(scaffold.projectDir);
      callsBySlug.set(scenario.slug, calls);

      const flat: string[] = [];
      const iface: string[] = [];
      for (const call of calls) {
        if (!isFlatDevkitReusableRef(call.ref)) {
          flat.push(`${call.callerFile}#${call.jobKey} → ${call.ref}`);
        }
        const declared = await interfaceFor(call.ref);
        if (declared) {
          for (const problem of validateInterface(call, declared)) {
            iface.push(
              `${call.callerFile}#${call.jobKey} → ${refFilename(call.ref)}: ${problem}`,
            );
          }
        }
      }
      flatViolations.set(scenario.slug, flat);
      interfaceViolations.set(scenario.slug, iface);
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — reusable calls are flat and satisfy the reusable interface`, () => {
      expect(
        flatViolations.get(scenario.slug) ?? [],
        `${scenario.slug}: subdirectory reusable refs (GitHub rejects these): ` +
          (flatViolations.get(scenario.slug) ?? []).join(', '),
      ).toEqual([]);
      expect(
        interfaceViolations.get(scenario.slug) ?? [],
        `${scenario.slug}: caller↔reusable interface mismatches: ` +
          (interfaceViolations.get(scenario.slug) ?? []).join('; '),
      ).toEqual([]);
    });
  }

  it('no-op guard — inspected ≥1 reusable call, incl. the two mobile reusables', () => {
    const all = [...callsBySlug.values()].flat();
    expect(all.length).toBeGreaterThan(0);
    const mobileRefs = [...MOBILE_SCENARIOS]
      .flatMap((slug) => callsBySlug.get(slug) ?? [])
      .map((c) => c.ref);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-deploy.yml@')),
      'expected a mobile scaffold to call gco-mobile-deploy.yml',
    ).toBe(true);
    expect(
      mobileRefs.some((r) => r.includes('/gco-mobile-e2e-android.yml@')),
      'expected a mobile scaffold to call gco-mobile-e2e-android.yml',
    ).toBe(true);
  });

  it('interface extraction is real — gco-mobile-deploy declares its 6 inputs + 3 secrets', async () => {
    const iface = await interfaceFor(
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-deploy.yml@v1',
    );
    expect(iface).toBeDefined();
    // `sentry-org` / `sentry-project` are INPUTS, not secrets: they are public
    // config (core/rules/secrets.md §2) fed from the caller's `vars.*`.
    expect([...iface!.inputs.keys()].sort()).toEqual([
      'environment',
      'publish-ota',
      'sentry-org',
      'sentry-project',
      'service-path',
      'version',
    ]);
    // PACKAGES_READ_TOKEN joins the interface because this reusable INSTALLS —
    // it is the organization secret that authenticates the private
    // @galanov-and-co/* read (the built-in token cannot: those packages are
    // unlinked).
    expect(iface!.secrets && [...iface!.secrets.keys()].sort()).toEqual([
      'EXPO_TOKEN',
      'PACKAGES_READ_TOKEN',
      'SENTRY_AUTH_TOKEN',
    ]);
  });

  it('every INSTALLING reusable declares PACKAGES_READ_TOKEN as required: false', async () => {
    // The callee half of the transport. `secrets: inherit` cannot be checked
    // statically against a declared interface (the contract checker skips it by
    // design), so this covers the other end: the reusable must DECLARE the
    // secret, or an inheriting caller still delivers nothing.
    //
    // `required: false` is not a style choice. A `required: true` would fail
    // EVERY caller that does not inherit — and destroy the `github.token`
    // fallback that is this plan's one-step backout.
    //
    // THE THREE SECURITY-SCAN REUSABLES ARE DELIBERATELY ABSENT, and the reason
    // is a property of their bodies rather than a category exemption. The list
    // enumerates reusables that INSTALL private `@galanov-and-co/*` packages;
    // `gco-semgrep.yml`, `gco-osv-scan.yml` and `gco-secret-scan.yml` install
    // nothing. Verified against the files, not inferred: none contains a `pnpm
    // install` (the npm route, `t1-ci-born-compliance.installsPrivateNpmPackages`)
    // and none contains a `docker/login-action` (the GHCR route,
    // `pullsPrivateGhcrImage`) — each delegates its whole scan to a project
    // `pnpm scan:*` script that runs a pinned public image, so no dependency tree
    // is ever resolved. `gco-secret-scan.yml` additionally references no
    // `${{ secrets.* }}` at all, which is why its thin caller correctly omits
    // `secrets: inherit` (inheriting into a reusable that consumes no secret hands
    // it every organization secret for nothing — `core/rules/secrets.md` §4, and
    // the `(d) gratuitous` assertion in `t1-ci-born-compliance`).
    //
    // Nothing else in this file needs extending for the new reusable either: the
    // flat-ref and caller↔callee interface checks above iterate EVERY scaffolded
    // workflow, so the emitted `secret-scan.yml` is covered the moment the
    // scaffolder emits it.
    const installing = [
      'gco-check-overrides.yml',
      'gco-d1-ci.yml',
      'gco-doctor.yml',
      'gco-e2e-ci.yml',
      'gco-frontend-ci.yml',
      'gco-frontend-psi.yml',
      'gco-frontend-vrt-baselines.yml',
      'gco-mobile-ci.yml',
      'gco-mobile-deploy.yml',
      'gco-mobile-e2e-android.yml',
      'gco-openapi-ci.yml',
      'gco-release-upload-artifacts.yml',
      'gco-workers-ci.yml',
    ];

    for (const file of installing) {
      const iface = await interfaceFor(
        `galanov-and-co/gco-devkit/.github/workflows/${file}@v1`,
      );
      expect(iface, `${file}: no workflow_call interface`).toBeDefined();
      const declared = iface!.secrets?.get('PACKAGES_READ_TOKEN');
      expect(
        declared,
        `${file} installs @galanov-and-co/* but does not declare PACKAGES_READ_TOKEN — ` +
          'an undeclared secret is never passed, `secrets: inherit` or not',
      ).toBeDefined();
      expect(
        declared?.required ?? false,
        `${file}: PACKAGES_READ_TOKEN must be required: false — a required secret breaks ` +
          'every non-inheriting caller and removes the github.token backout',
      ).toBe(false);
    }

    // No-op guard: the list above really did resolve to real interfaces.
    expect(installing.length).toBe(13);
  });

  it('negative (top-level) — a subdirectory ref fails, a flat ref passes', () => {
    expect(
      isFlatDevkitReusableRef(
        'galanov-and-co/gco-devkit/.github/workflows/common/go/ci.yml@v1',
      ),
    ).toBe(false);
    expect(
      isFlatDevkitReusableRef(
        'galanov-and-co/gco-devkit/.github/workflows/gco-go-ci.yml@v1',
      ),
    ).toBe(true);
  });

  it('negative (interface) — flags undeclared/missing inputs and unmapped required secrets', () => {
    const iface: WorkflowCallInterface = {
      inputs: new Map([
        ['service-path', { required: true, hasDefault: false }],
        ['publish-ota', { required: false, hasDefault: true }],
      ]),
      secrets: new Map([['EXPO_TOKEN', { required: true }]]),
    };
    const base = { callerFile: 'x.yml', jobKey: 'deploy', ref: 'r' };

    // A correct call is clean.
    expect(
      validateInterface(
        { ...base, withKeys: new Set(['service-path']), secrets: new Set(['EXPO_TOKEN']) },
        iface,
      ),
    ).toEqual([]);

    // A typo'd input + a missing required input + an unmapped required secret.
    const problems = validateInterface(
      { ...base, withKeys: new Set(['serivce-path']), secrets: new Set() },
      iface,
    );
    expect(problems).toContain("undeclared input 'serivce-path'");
    expect(problems).toContain("missing required input 'service-path'");
    expect(problems).toContain("missing required secret 'EXPO_TOKEN'");
  });
});
