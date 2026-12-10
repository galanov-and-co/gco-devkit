/**
 * run — the scenario→check matrix (execution plan §6.7).
 *
 * §6.7 names a "scenario → check matrix" as a REQUIRED DELIVERABLE: a data
 * structure mapping each scenario to the checks it exercises. `scenarioCheckMatrix`
 * (`harness/run.ts`) IS that structure; this file asserts it directly and proves
 * the §6.7 per-instance contract.
 *
 * WHAT THIS ASSERTS:
 *  1. Every scenario maps to a non-empty, well-formed check list.
 *  2. The PER-INSTANCE HALVING is encoded and coherent: for every
 *     multi-instance family, the LATER instance's check set is a PROPER,
 *     NON-EMPTY SUBSET of the first's, and still carries the check that covers
 *     the property which genuinely differs per instance (the per-service
 *     codegen for worker/go; the interpolated-config `build` for
 *     website/mobile).
 *  3. The declared per-family check sets have not drifted from the run files
 *     that execute them (a pinned tripwire — see `EXPECTED_*` below).
 *  4. The structural per-instance CI-emission guarantee (§6.7): each instance
 *     of a multi-* scenario gets its OWN generated CI workflow file — both
 *     `worker-api-ci.yml` and `worker-edge-ci.yml` exist; per-D1 `d1-*-ci.yml`.
 *  5. (retired) F5 — per-DB postgres host-port offsets. A project has one
 *     Postgres database, so there is no second container to collide with;
 *     `structure-refused-scenarios` asserts the two-database shape is refused.
 *  6. The lefthook family matches the hooks the scaffolder actually emits,
 *     compared against each generated scaffold's own `lefthook.yml`.
 *  7. The matrix's union covers every §6.3-tagged run check family at least once.
 *
 * WHY (2) AND (3) ARE SHAPED THIS WAY. The check they replace asserted that two
 * instances' check IDS do not overlap — but ids are built as
 * `website:<instance>:<check>`, so distinct instances can NEVER share one. It
 * passed whether the matrix was edited, un-edited, right or wrong. Comparing
 * the CHECK sets (`RunTierCheck.check`, not the id) is what can fail: equal sets mean
 * the halving is not encoded, a missing floor check means a per-instance
 * property lost its cover, and the pinned tables mean a check cannot be added
 * to the matrix without someone looking at the run file that would have to run
 * it. The tables are a DRIFT TRIPWIRE, not proof of execution — nothing here
 * runs a scaffolded check.
 *
 * This is a STRUCTURAL run file (Phase 1 generate only — no install) so the
 * required §6.7 deliverable is verified cheaply and always, independent of the
 * Docker/Go capability gating that the executing run files carry.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  familyInstances,
  laterInstanceRows,
  listScaffoldFiles,
  localizedRows,
  httpRows,
  readYamlFile,
  SCENARIOS,
  scenarioCheckMatrix,
  type GeneratedScaffold,
  type PerInstanceFamily,
  type Scenario,
  type RunTierCheck,
} from '../harness/index.js';

/** One multi-instance family of one scenario, and what §6.7 requires of it. */
interface PerInstanceExpectation {
  /** Scenario slug carrying ≥2 instances of `family`. */
  readonly slug: string;
  readonly family: PerInstanceFamily;
  /** The first instance and the later one, in scaffold order. */
  readonly instances: readonly [first: string, later: string];
  /**
   * Checks the LATER instance MUST still carry. Each names the property that
   * is genuinely per-instance and has no other cover:
   *  - worker / go codegen — each service generates into its own output,
   *    which only that service's own check diffs.
   *  - website / mobile `build` — the only per-instance interpolated config
   *    (`astro.config.ts`'s `base`/`outDir`; the app's Metro/`app.config`
   *    identity) is exercised by building THAT instance.
   */
  readonly mustKeep: readonly string[];
}

/**
 * Every multi-instance family the suite carries — including `full-multi-stack`,
 * which is the ONLY scenario the executing run files actually run against. The
 * three `multi-*` scenarios are structure-tier shapes; asserting the halving on them
 * alone would validate scenarios run never executes while the battery that was
 * halved went unchecked.
 *
 * Its two Workers are not two instances of one shape: `api` takes the i18n part
 * and `edge` does not, so each is the first of its shape and runs the full
 * battery. The Worker halving is read on `multi-worker` alone, and
 * {@link EXPECTED_LOCALIZED_ROWS} pins what a Worker without the part skips.
 */
const PER_INSTANCE_EXPECTATIONS: readonly PerInstanceExpectation[] = [
  {
    slug: 'multi-worker',
    family: 'worker',
    instances: ['api', 'edge'],
    mustKeep: ['openapi:codegen:check'],
  },
  {
    slug: 'multi-website',
    family: 'website',
    instances: ['main', 'admin'],
    mustKeep: ['build'],
  },
  {
    slug: 'multi-go',
    family: 'go',
    instances: ['api', 'worker'],
    mustKeep: ['openapi-codegen-check'],
  },
  {
    slug: 'full-multi-stack',
    family: 'website',
    instances: ['main', 'admin'],
    mustKeep: ['build'],
  },
  {
    slug: 'full-multi-stack',
    family: 'go',
    instances: ['server', 'worker'],
    mustKeep: ['openapi-codegen-check'],
  },
  {
    slug: 'full-multi-stack',
    family: 'mobile',
    instances: ['rider', 'driver'],
    mustKeep: ['build'],
  },
];

/**
 * The FIRST instance's declared checks, per family — pinned here so the matrix
 * cannot gain or lose a check silently. Every entry must name a row the owning
 * `run-<family>-checks` file EXECUTES; adding one that no row runs is declared
 * coverage that does not happen, which is exactly how the matrix drifted before
 * (it claimed `root:commitlint`, which `run-root-checks` never ran, and omitted
 * worker `lint:tsc`, website `lint:svelte` and mobile `build`, which do run).
 */
const EXPECTED_FIRST_INSTANCE: Record<PerInstanceFamily, readonly string[]> = {
  website: [
    'a11y',
    'build',
    'format:check',
    'lint:astro',
    'lint:code',
    'lint:css',
    'lint:svelte',
    'performance:lighthouse',
    'performance:page-weight',
    'seo:check',
    'test:build',
    'test:integration',
    'test:unit',
    'vrt:check',
  ],
  worker: [
    'build',
    'bundle-size:check',
    'format:check',
    'lint:code',
    'lint:tsc',
    'openapi:codegen:check',
    'test:integration',
    'test:unit',
  ],
  go: ['fmt-check', 'lint', 'openapi-codegen-check', 'test-cover'],
  mobile: [
    'build',
    'deps:expo-catalog:check',
    'eas-build-pre-install',
    'format:check',
    'lint:code',
    'test:unit',
  ],
};

/**
 * The LATER instance's declared checks, per family (§6.7 halving) — pinned for
 * the same reason. The rationale for each survivor lives in the owning run
 * file's header; shrinking one of these lists means a per-instance property
 * lost its last cover, so it must be a deliberate edit in both places.
 */
const EXPECTED_LATER_INSTANCE: Record<PerInstanceFamily, readonly string[]> = {
  website: ['build', 'lint:astro', 'performance:page-weight'],
  worker: ['bundle-size:check', 'openapi:codegen:check'],
  go: ['openapi-codegen-check'],
  mobile: ['build', 'format:check', 'lint:code'],
};

/**
 * The same survivor lists at ROW granularity — the granularity the §6.7
 * decision was made at, and the one the check-level tables above cannot reach.
 *
 * Six of the nine surviving check groups keep only PART of the group, so two
 * rows can collapse to one check name: flip `openapi:codegen:check:positive` off and
 * every check-level assertion here stays green because the negative row still
 * carries the check, while `run-worker-checks` registers one row fewer for
 * `edge`. That was measured, by mutation, not reasoned about.
 *
 * 12 rows — the figure the phase decided on ("12 of instance 2's 71 tests are
 * kept").
 */
const EXPECTED_LATER_INSTANCE_ROWS: Record<PerInstanceFamily, readonly string[]> = {
  website: ['build:positive', 'lint:astro:positive', 'performance:page-weight:react-island'],
  worker: [
    'bundle-size:check:positive',
    'bundle-size:check:negative',
    'openapi:codegen:check:positive',
    'openapi:codegen:check:negative',
  ],
  go: ['openapi-codegen-check:positive', 'openapi-codegen-check:negative'],
  mobile: ['build:positive', 'format:check:positive', 'lint:code:restricted-import:negative'],
};

/**
 * The Worker rows only a Worker with the i18n part (`"i18n": true`) registers.
 * Each one's check is carried by unmarked rows too, so the check-level tables
 * cannot see a row leave or join this list.
 */
const EXPECTED_LOCALIZED_ROWS: readonly string[] = [
  'build:bundle-input:negative',
  'build:language-gate:negative',
  'test:unit:error-code-key:negative',
];

/**
 * The ROOT family's declared checks — pinned for the same reason as the
 * per-instance tables, and it had no cover at all until now.
 *
 * `root` is not a `PerInstanceFamily`, so every table above skips it, and the
 * only other root assertion in this file is that *some* scenario exercises the
 * family — which stays true however wrong the list is. That gap is not
 * theoretical: this matrix has already drifted on root once (it claimed
 * `root:commitlint`, which nothing runs), and it had drifted again —
 * `deps:maturity-gate:check` was executed by two rows in `run-root-checks` while
 * the matrix declared neither.
 *
 * Split in two because the root family is scenario-dependent in exactly one way:
 * the openapi pair is gated on a worker or go component.
 */
const EXPECTED_ROOT_ALWAYS: readonly string[] = [
  'deps:maturity-gate:check',
  'deps:overrides:check',
  'gco-doctor',
  'scan:osv',
  'scan:secrets:history',
  'scan:semgrep',
];

/** Added to the root family only when the scenario has a worker or a go service. */
const EXPECTED_ROOT_WITH_OPENAPI: readonly string[] = [
  'openapi:codegen:check',
  'openapi:manifest:check',
];

/** The check names of every ROOT matrix entry for a scenario, sorted. */
function rootChecksFor(checks: readonly RunTierCheck[]): string[] {
  return checks
    .filter((c) => c.family === 'root')
    .map((c) => c.check)
    .sort();
}

/** The check names of every matrix entry for one family + instance, sorted. */
function checksFor(
  checks: readonly RunTierCheck[],
  family: PerInstanceFamily,
  instance: string,
): string[] {
  return checks
    .filter((c) => c.family === family && c.instance === instance)
    .map((c) => c.check)
    .sort();
}

/** The scenario with this slug — throws (loudly) on a typo in the tables above. */
function scenarioFor(slug: string): Scenario {
  const scenario = SCENARIOS.find((s) => s.slug === slug);
  if (!scenario) throw new Error(`no scenario "${slug}" in SCENARIOS`);
  return scenario;
}

describe('run — scenario→check matrix (§6.7 deliverable) [run]', () => {
  // ── (1) the matrix is well-formed for every scenario ────────────────────
  for (const scenario of SCENARIOS) {
    it(`${scenario.slug} — maps to a non-empty, well-formed check list`, () => {
      const checks = scenarioCheckMatrix(scenario);
      expect(
        checks.length,
        `${scenario.slug}: empty check list — the matrix is a no-op`,
      ).toBeGreaterThan(0);
      // Every entry has a stable id, a known family, and a check name — and the
      // id is composed from them, so a filter on `family`/`instance` and a
      // lookup by id can never disagree.
      for (const c of checks) {
        expect(c.id, `${scenario.slug}: check with no id`).toBeTruthy();
        expect(
          ['root', 'website', 'worker', 'go', 'mobile', 'e2e', 'lefthook'],
        ).toContain(c.family);
        expect(c.check, `${scenario.slug}: ${c.id} has no check name`).toBeTruthy();
        // A lefthook hook NAME already carries its component (`main-format`)
        // and is unique across a project's `lefthook.yml` by construction, so
        // its id does not repeat the instance; the field is still set, for
        // grouping.
        const expectedId =
          c.instance === undefined || c.family === 'lefthook'
            ? `${c.family}:${c.check}`
            : `${c.family}:${c.instance}:${c.check}`;
        expect(
          c.id,
          `${scenario.slug}: id "${c.id}" is not composed of its own ` +
            `family/instance/check fields`,
        ).toBe(expectedId);
      }
      // Ids are unique within a scenario.
      const ids = checks.map((c) => c.id);
      expect(new Set(ids).size, `${scenario.slug}: duplicate check ids`).toBe(
        ids.length,
      );
    });
  }

  // ── (2) the per-instance halving is encoded, and it can fail ────────────
  for (const expectation of PER_INSTANCE_EXPECTATIONS) {
    const { slug, family, instances, mustKeep } = expectation;
    const [first, later] = instances;

    it(`${slug} — ${family}: the later instance runs a PROPER SUBSET of the first (§6.7)`, () => {
      const checks = scenarioCheckMatrix(scenarioFor(slug));
      const firstChecks = checksFor(checks, family, first);
      const laterChecks = checksFor(checks, family, later);

      expect(
        firstChecks.length,
        `${slug}: no ${family} checks for the first instance "${first}" — ` +
          `§6.7 requires per-instance entries`,
      ).toBeGreaterThan(0);
      // NON-EMPTY: the later instance must still be asserted at all. An empty
      // list would satisfy "subset" trivially — that is the halving turning
      // into a deletion.
      expect(
        laterChecks.length,
        `${slug}: no ${family} checks for the later instance "${later}" — ` +
          `the per-instance battery is not a deletion`,
      ).toBeGreaterThan(0);
      // SUBSET: the later instance may only run checks the first also runs.
      const extra = laterChecks.filter((c) => !firstChecks.includes(c));
      expect(
        extra,
        `${slug}: ${family} instance "${later}" declares check(s) the first ` +
          `instance does not run: ${extra.join(', ')}`,
      ).toEqual([]);
      // PROPER: strictly smaller. Equal sets mean the halving is declared
      // nowhere, and the matrix would print full per-instance coverage while
      // the run file runs the reduced battery.
      expect(
        laterChecks.length,
        `${slug}: ${family} instance "${later}" declares the SAME ${laterChecks.length} ` +
          `checks as "${first}" — the §6.7 halving is not encoded in the matrix`,
      ).toBeLessThan(firstChecks.length);
    });

    it(`${slug} — ${family}: the later instance keeps its per-instance cover`, () => {
      const laterChecks = checksFor(
        scenarioCheckMatrix(scenarioFor(slug)),
        family,
        later,
      );
      const missing = mustKeep.filter((c) => !laterChecks.includes(c));
      expect(
        missing,
        `${slug}: ${family} instance "${later}" no longer declares ` +
          `${missing.join(', ')} — that check is the only cover for a property ` +
          `which differs per instance (see the ${family} run file's header). ` +
          `Declared: ${laterChecks.join(', ')}`,
      ).toEqual([]);
    });
  }

  // ── (3) drift tripwire — the declared sets versus what run executes ──────
  it('the declared per-family check sets match the run files that execute them', () => {
    // `full-multi-stack` carries two instances of every per-instance family, so
    // one scenario exercises both columns of the table; its two Workers are of
    // two shapes, so the Worker later instance is read on `multi-worker`.
    const instancesByFamily: Record<PerInstanceFamily, [slug: string, first: string, later: string]> = {
      website: ['full-multi-stack', 'main', 'admin'],
      worker: ['multi-worker', 'api', 'edge'],
      go: ['full-multi-stack', 'server', 'worker'],
      mobile: ['full-multi-stack', 'rider', 'driver'],
    };
    for (const [family, [slug, first, later]] of Object.entries(instancesByFamily) as [
      PerInstanceFamily,
      [string, string, string],
    ][]) {
      const checks = scenarioCheckMatrix(scenarioFor(slug));
      expect(
        checksFor(checks, family, first),
        `the ${family} FIRST-instance check set has drifted. Every entry must ` +
          `name a row run-${family}-checks EXECUTES — add the row, or drop the ` +
          `declaration; do not update this table on its own.`,
      ).toEqual([...EXPECTED_FIRST_INSTANCE[family]].sort());
      expect(
        checksFor(checks, family, later),
        `the ${family} LATER-instance check set has drifted. Shrinking it means ` +
          `a per-instance property lost its last cover; growing it means the ` +
          `halving no longer matches run-${family}-checks.`,
      ).toEqual([...EXPECTED_LATER_INSTANCE[family]].sort());
    }
  });

  // ── (3b) the survivor lists, at ROW granularity ─────────────────────────
  it('the per-instance survivor lists are pinned per ROW, not per check', () => {
    let total = 0;
    for (const family of Object.keys(EXPECTED_LATER_INSTANCE_ROWS) as PerInstanceFamily[]) {
      const rows = laterInstanceRows(family).sort();
      total += rows.length;
      expect(
        rows,
        `the ${family} per-instance survivor ROWS have changed. Every entry is ` +
          `a row run-${family}-checks still registers for a later instance ` +
          `because the property it asserts differs per instance — dropping one ` +
          `is a coverage decision, and the check-level tables above cannot see ` +
          `it when another row of the same check group survives.`,
      ).toEqual([...EXPECTED_LATER_INSTANCE_ROWS[family]].sort());
    }
    expect(
      total,
      'the §6.7 halving keeps 12 of a later instance set of rows',
    ).toBe(12);
  });

  // ── (3b') a Worker without the i18n part skips the localized rows ─────────
  it('the Worker rows that need the i18n part are pinned per ROW', () => {
    expect(
      localizedRows('worker').sort(),
      'the Worker rows marked `localized` have changed. A marked row runs only ' +
        'on a Worker with "i18n": true; marking one more drops it from every ' +
        'Worker without the part.',
    ).toEqual([...EXPECTED_LOCALIZED_ROWS].sort());
    for (const family of ['website', 'go', 'mobile'] as const) {
      expect(localizedRows(family), `${family} rows marked localized`).toEqual([]);
    }
  });

  it('full-multi-stack runs the full Worker battery once per shape, and none of it on its host', () => {
    const scenario = scenarioFor('full-multi-stack');
    // A host takes no HTTP worker's slot: it is a later instance whatever its place, so `api` and `edge` stay first.
    expect(familyInstances(scenario, 'worker')).toEqual([
      { name: 'api', battery: 'full', localized: true, role: 'http' },
      { name: 'edge', battery: 'full', localized: false, role: 'http' },
      { name: 'tenant', battery: 'per-instance', localized: true, role: 'durable-object' },
    ]);
    const checks = scenarioCheckMatrix(scenario);
    for (const instance of ['api', 'edge']) {
      expect(checksFor(checks, 'worker', instance), `worker ${instance}`).toEqual(
        [...EXPECTED_FIRST_INSTANCE.worker].sort(),
      );
    }
    // The later-instance rows are an HTTP worker's OpenAPI and bundle checks; a host has neither. Its own rows are
    // plain test rows in run-durable-object-checks.
    expect(checksFor(checks, 'worker', 'tenant'), 'host tenant').toEqual([]);
  });

  it("pins the Worker rows a host never runs: an HTTP worker's OpenAPI surface, bundle and error codes", () => {
    expect(httpRows('worker')).toEqual([
      'lint:tsc:positive',
      'lint:tsc:negative',
      'openapi:codegen:check:positive',
      'openapi:codegen:check:negative',
      'test:unit:error-code-key:negative',
      'bundle-size:check:positive',
      'bundle-size:check:negative',
    ]);
  });

  // ── (3c) the ROOT family is pinned, in both of its two shapes ───────────
  for (const scenario of SCENARIOS) {
    const hasWorkerOrGo = scenario.components.some(
      (c) => c.type === 'worker' || c.type === 'go',
    );
    it(`${scenario.slug} — the root family declares exactly what run-root-checks runs`, () => {
      const expected = [
        ...EXPECTED_ROOT_ALWAYS,
        ...(hasWorkerOrGo ? EXPECTED_ROOT_WITH_OPENAPI : []),
      ].sort();
      expect(
        rootChecksFor(scenarioCheckMatrix(scenario)),
        `${scenario.slug}: the root family drifted. Every entry must name a row ` +
          `run-root-checks EXECUTES, and every row it executes must be declared — ` +
          `a check that runs undeclared is coverage the §6.7 deliverable cannot see.`,
      ).toEqual(expected);
    });
  }

  // ── (7) the matrix union covers every run check family ───────────────────
  it('the matrix union exercises every §6.3 run check family', () => {
    const families = new Set<string>();
    for (const scenario of SCENARIOS) {
      for (const c of scenarioCheckMatrix(scenario)) families.add(c.family);
    }
    for (const family of [
      'root',
      'website',
      'worker',
      'go',
      'mobile',
      'e2e',
      'lefthook',
    ]) {
      expect(
        families.has(family),
        `no scenario exercises the "${family}" check family`,
      ).toBe(true);
    }
    // Emit the matrix summary so the run output carries the §6.7 deliverable.
    const summary = SCENARIOS.map(
      (s) => `  ${s.slug}: ${scenarioCheckMatrix(s).length} checks`,
    ).join('\n');
    console.log(`[§6.7] scenario→check matrix:\n${summary}`);
  });
});

// ── (4)(5)(6) — assertions that need a generated scaffold ──────────────────
/**
 * The scenarios this describe generates — ONE list, consumed by both the
 * per-scenario emission assertions and the lefthook comparison below, so a
 * scenario cannot be generated without its `lefthook.yml` being compared.
 *
 * `mobile-only` is here for the LEFTHOOK comparison specifically: it is the
 * only scenario in this list carrying a mobile component. Without it,
 * `LEFTHOOK_COMPONENT_HOOKS.mobile` (`harness/run.ts`) was the one matrix family
 * never compared against a real emitted `lefthook.yml` — measured, by mutation:
 * appending a hook the scaffolder never emits to that family left this file
 * 41/41 GREEN. `structure-lefthook-globs`'s `mobile-only` `expectedCommands` pins the
 * SCAFFOLD's hooks (create vs add), not the matrix's declaration of them, so it
 * is not a cover for this.
 */
const GENERATED_SLUGS = [
  'multi-worker',
  'multi-website',
  'multi-go',
  'multi-schema-d1',
  'mobile-only',
] as const;

describe('run — per-instance emission (§6.7) [run]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    // `mobile-only` carries the mobile lefthook family; the rest the
    // per-instance CI-emission one.
    // All generate-only — no install.
    for (const slug of GENERATED_SLUGS) {
      scaffolds.set(
        slug,
        await generateViaCreate(scenarioFor(slug), { generateLockfile: false }),
      );
    }
  }, 8 * 60_000);

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  /** Assert each named workflow file exists in the scaffold. */
  async function assertWorkflowsExist(
    scaffold: GeneratedScaffold,
    workflowFiles: string[],
  ): Promise<void> {
    const files = await listScaffoldFiles(scaffold.projectDir);
    const workflows = files.filter(
      (f) => f.startsWith('.github/workflows/') && f.endsWith('.yml'),
    );
    for (const wf of workflowFiles) {
      expect(
        workflows.some((w) => w.endsWith(`/${wf}`)),
        `expected per-instance CI workflow "${wf}" — found:\n  ` +
          workflows.join('\n  '),
      ).toBe(true);
    }
  }

  it('multi-worker — emits a CI workflow per worker instance', async () => {
    // §6.7 — both worker CI files exist; each runs that worker's checks.
    await assertWorkflowsExist(scaffolds.get('multi-worker')!, [
      'worker-api-ci.yml',
      'worker-edge-ci.yml',
    ]);
  });

  it('multi-website — emits a CI workflow per website instance (F13)', async () => {
    await assertWorkflowsExist(scaffolds.get('multi-website')!, [
      'website-main-ci.yml',
      'website-admin-ci.yml',
    ]);
  });

  it('multi-go — emits a CI workflow per Go instance', async () => {
    await assertWorkflowsExist(scaffolds.get('multi-go')!, [
      'go-api-ci.yml',
      'go-worker-ci.yml',
    ]);
  });

  it('multi-schema-d1 — emits a CI workflow per D1 database (per-DB db:check)', async () => {
    // §6.7 — multi-schema-d1 must run db:check PER D1; each D1 gets its own
    // d1 CI workflow (D9 emits a d1 ci.yml per d1 component).
    await assertWorkflowsExist(scaffolds.get('multi-schema-d1')!, [
      'd1-main-ci.yml',
      'd1-audit-ci.yml',
    ]);
  });

  // ── (6) the lefthook family versus the emitted lefthook.yml ─────────────
  for (const slug of GENERATED_SLUGS) {
    it(`${slug} — the matrix's lefthook family matches the emitted lefthook.yml`, async () => {
      // The one part of the matrix that can be checked against the scaffolder's
      // real output rather than against a pinned table: `lefthook.yml` names
      // every hook the project has, so the declaration is either exactly that
      // set or wrong. `run-lefthook` runs the §6.5 protocol against `full-stack`
      // and `mobile-only`; before this the whole lefthook family was absent
      // from the matrix and that file was invisible to it.
      const scaffold = scaffolds.get(slug)!;
      const doc = (await readYamlFile(scaffold.projectDir, 'lefthook.yml')) as Record<
        string,
        { commands?: Record<string, unknown> } | undefined
      >;
      const emitted = new Set<string>();
      for (const block of ['pre-commit', 'pre-push', 'commit-msg']) {
        for (const hook of Object.keys(doc[block]?.commands ?? {})) {
          emitted.add(hook);
        }
      }
      // §6.4 no-op guard — an unparsed or empty document would make the set
      // comparison below pass only by comparing nothing against nothing.
      expect(
        emitted.size,
        `${slug}: no hooks parsed out of lefthook.yml — the comparison below ` +
          `would be vacuous`,
      ).toBeGreaterThan(0);
      const declared = scenarioCheckMatrix(scenarioFor(slug))
        .filter((c) => c.family === 'lefthook')
        .map((c) => c.check);
      expect(
        declared.sort(),
        `${slug}: the matrix's lefthook declaration and the scaffolded ` +
          `lefthook.yml disagree`,
      ).toEqual([...emitted].sort());
    });
  }
});

/** Re-export for any later consumer wanting the typed matrix. */
export type { Scenario, RunTierCheck };
