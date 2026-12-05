/**
 * UNIT — the `issues-schema` pair's own contract (plan step 3.6).
 *
 * `gco-issues-schema-verify.yml` is an INTERNAL reusable: the scaffolder emits no caller
 * for it, so none of the scaffold-facing guards reach it. `structure-reusable-workflow-contract`
 * validates emitted callers; `devkit-reusable-workflow-contract` derives its set from the
 * workflow TEMPLATES. Neither would notice if this caller grew a `run:` step, dropped its
 * path filter, or started passing `pending` on `push`. The runner-class inventory covers
 * the route and nothing else. So the pair's own properties are asserted here.
 *
 * The three that are load-bearing, in the order the plan's Definition of Done states them:
 *
 *   1. The caller INLINES NO LOGIC and PASSES NO RUNNER (`devkit/rules/reusable-workflows.md`
 *      §5, §10). A thin caller that grows a step is the migration §5 exists to avoid.
 *   2. Only `pull_request` passes `mode: pending` — `schedule`, `push` and
 *      `workflow_dispatch` all pass `strict`. D17's tolerance is a property of the review
 *      window, and this is what stops it leaking onto `main`.
 *   3. The path filter is `packages/issues/**`, not the schema file alone, plus the reusable it
 *      calls. The verifier's own code and the reusable decide what drift means, so a filter
 *      narrower than the check is how the two drift apart.
 *
 * WHY A UNIT TEST AND NOT AN ACCEPTANCE ONE. Nothing here generates, installs or reads a
 * scaffold; every assertion reads `DEVKIT_ROOT`. `devkit/how-to/update-acceptance-suite.md`:
 * a test that never reads a generated scaffold is not a structure-tier acceptance test, and belongs
 * where the default `pnpm test` gates it on every pull request.
 *
 * Leaf imports only (`harness/devkit-root.js`, `harness/reusable-contract.js`,
 * `harness/runner-class.js`), never `harness/index.js`: the barrel installs SIGINT/SIGTERM
 * handlers at import time.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  asRecord,
  extractInterface,
  validateInterface,
  type ReusableCall,
} from '../harness/reusable-contract.js';
import {
  callerRunnerArgumentProblems,
  reusableRunnerInputProblems,
  routeForRunsOn,
} from '../harness/runner-class.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');
const REUSABLE = 'gco-issues-schema-verify.yml';
const CALLER = 'devkit-issues-schema-verify.yml';
/** The reusable's file name as the caller must spell it — the internal `./` form (§3). */
const LOCAL_REF = `./.github/workflows/${REUSABLE}`;

async function doc(file: string): Promise<unknown> {
  return parseYaml(await readFile(path.join(WORKFLOWS, file), 'utf8')) as unknown;
}

async function text(file: string): Promise<string> {
  return readFile(path.join(WORKFLOWS, file), 'utf8');
}

/**
 * A value read from parsed YAML or JSON, narrowed to a string before it is used. `String(x)`
 * on an `unknown` stringifies a mapping to `[object Object]`, which then satisfies a
 * `toContain` or a regex that never actually matched the value — the narrowing has to come
 * first, and a structurally wrong value must fall to the fallback rather than to a lookalike.
 */
function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

/**
 * One `with:` value, asserted to be a string before it is read. A bare `String(x ?? '')`
 * would stringify a mapping to `[object Object]` and let a structurally wrong value satisfy
 * a regex that never matched it — the assertion has to come first.
 */
function withInput(job: Record<string, unknown> | undefined, key: string): string {
  const raw = asRecord(job?.['with'])?.[key];
  expect(typeof raw, `with.${key} must be a string expression, got ${typeof raw}`).toBe('string');
  return raw as string;
}

/** `on:` survives YAML 1.1's boolean coercion as `true` under some readers; accept both. */
function triggers(root: Record<string, unknown> | undefined): Record<string, unknown> {
  return asRecord(root?.['on']) ?? asRecord(root?.[true as unknown as string]) ?? {};
}

describe('gco-issues-schema-verify — the reusable', () => {
  it('declares the four inputs and the two secrets, and no runner-selection input', async () => {
    const parsed = await doc(REUSABLE);
    const iface = extractInterface(parsed);

    expect([...iface.inputs.keys()].sort()).toEqual(['apply', 'github-environment', 'mode', 'version']);
    // `version` is required and has no default ON PURPOSE. A default would let a caller
    // silently float, and the pinned version is the whole reason the gate verifies what
    // consumers run rather than whatever the registry served that morning.
    expect(iface.inputs.get('version')).toEqual({ required: true, hasDefault: false });
    expect(iface.inputs.get('mode')?.hasDefault).toBe(true);
    expect(iface.inputs.get('apply')?.hasDefault).toBe(true);

    // Two credentials, declared separately because neither can do the other's job: the npm
    // registry accepts only a classic PAT, and the built-in token reaches no organization
    // Projects v2 or issue field at any permission setting.
    // Each under its full name alone (13.1's second release dropped the old names).
    expect(iface.secrets && [...iface.secrets.keys()].sort()).toEqual([
      'GH__CI__ORG_BOT_PRIVATE_KEY',
      'GH__CI__PACKAGES_R_TOKEN',
    ]);
    // `required: false` keeps the missing-credential case ANNOUNCED by the auth step's
    // warning instead of arriving as an opaque registry 401.
    for (const secret of iface.secrets?.values() ?? []) expect(secret.required).toBe(false);

    // §10 — a reusable may not let a caller choose the runner.
    expect(reusableRunnerInputProblems(REUSABLE, parsed)).toEqual([]);
  });

  it('carries its own concurrency block, keyed past the caller ref (§8)', async () => {
    const root = asRecord(await doc(REUSABLE));
    const group = asRecord(root?.['concurrency'])?.['group'];
    expect(typeof group).toBe('string');
    // `${{ github.ref }}` ALONE is insufficient: inside a called workflow it resolves to the
    // CALLER's ref, which is identical for a scheduled run and a dispatched apply on `main`,
    // so the second would cancel the first. The group must also carry what distinguishes the
    // invocations.
    expect(group as string).toContain('github.ref');
    expect(group as string).toContain('inputs.mode');
    expect(group as string).toContain('inputs.apply');
    // AND the event. On `main` a `schedule` run, a `push` run and a dispatched `apply: false`
    // run all carry the same ref, the same mode and the same apply, so without this they
    // share one group — and with `cancel-in-progress` live on the non-apply side, one
    // cancels another. A cancelled daily run is a gate that silently stopped reporting.
    // The caller keys on it too; the callee needs its own because a second caller could not
    // be made to.
    expect(
      group as string,
      'the callee concurrency group must key on github.event_name, or a push cancels the daily run on main',
    ).toContain('github.event_name');
  });

  it('owns exactly one runner route, and it is the hosted one (§10)', async () => {
    const jobs = asRecord(asRecord(await doc(REUSABLE))?.['jobs']) ?? {};
    const routes = Object.entries(jobs).map(([key, raw]) => {
      const runsOn = asRecord(raw)?.['runs-on'];
      return [key, typeof runsOn === 'string' ? routeForRunsOn(runsOn) : undefined] as const;
    });
    expect(routes).toEqual([['verify', 'HOSTED']]);

    // The exclusion must be NAMED, and §10 requires a credential-bearing one to say which
    // kind of credential pins it. `GH__CI__ORG_BOT_PRIVATE_KEY` is a write-capable organization
    // secret: the installation it authenticates carries write on contents, issues, pull
    // requests, checks, issue fields, issue types and organization projects across every
    // repository. The narrowing this workflow does bounds what the job ASKS for, never what
    // the runner is handed.
    const body = await text(REUSABLE);
    expect(body).toMatch(/runner-class: credential-bearing/);
    expect(body).toMatch(/GH__CI__ORG_BOT_PRIVATE_KEY/);
  });

  it('runs the PUBLISHED CLI and builds nothing from the checkout', async () => {
    const body = await text(REUSABLE);
    // The version is the caller's pin, threaded through — never a literal here, and never a
    // range.
    expect(body).toContain('pnpm dlx "@galanov-and-co/issues@${VERSION}"');
    // A build of the local package would make the gate pass on code no one has installed.
    expect(body).not.toMatch(/pnpm\s+(-C\s+\S+\s+)?(--filter\s+\S+\s+)?run\s+build/);
    expect(body).not.toMatch(/pnpm\s+install/);
    // The SCHEMA is the checkout's, even though the CODE is the registry's: a push that
    // changes `issue-schema.yaml` must not be verified against the previously published copy.
    expect(body).toContain('--schema packages/issues/issue-schema.yaml');
  });

  it('pins the permission set step 3.2 measured, gates both creation permissions on `apply`, and holds Projects write as the one constant write', async () => {
    const jobs = asRecord(asRecord(await doc(REUSABLE))?.['jobs']) ?? {};
    const steps = asRecord(jobs['verify'])?.['steps'];
    expect(Array.isArray(steps)).toBe(true);
    const mint = (steps as unknown[])
      .map((step) => asRecord(step))
      .find((step) => typeof step?.['uses'] === 'string' && String(step['uses']).includes('create-github-app-token'));
    expect(mint, 'no create-github-app-token step — nothing mints the store credential').toBeDefined();

    const granted = Object.fromEntries(
      Object.entries(asRecord(mint?.['with']) ?? {})
        .filter(([key]) => key.startsWith('permission-'))
        .map(([key, value]) => [key, String(value)]),
    );

    // THE EXACT SET, not a superset. Step 3.2's whole product is this list — each name was
    // dropped in turn against the live store and the CLI's failure recorded — so a
    // permission added here without repeating that measurement is an unmeasured grant, and
    // one deleted is either dead weight or an exit-2 waiting for the next run.
    // `permission-metadata` is deliberately absent: it is auto-granted and has no input.
    expect(Object.keys(granted).sort()).toEqual([
      'permission-contents',
      'permission-issue-fields',
      'permission-issue-types',
      'permission-issues',
      'permission-organization-projects',
    ]);

    // `contents` and `issue_types` stay READ in BOTH modes. `contents` is only ever used to
    // read bot configuration files — and it must stay present, because without it those reads
    // return null, `bot_label_missing` silently stops checking, and verify reports a match it
    // did not establish. Nothing creates an issue type.
    //
    // `organization_projects` is WRITE in BOTH modes, a constant rather than gated on
    // `inputs.apply`, because what needs it is a READ every mode makes: GitHub refuses the
    // project's built-in workflows under read (run 36104789964, galanov-and-co/gco-devkit#577)
    // and has no separate App permission for them. Apply still makes NO project mutation:
    // `ApplyAction` in `packages/issues/src/schema/apply.ts` has exactly `create_label` and
    // `create_issue_field`, and an option add is refused on both surfaces. Asserted as a
    // constant so a gate on `apply` — which would drop the workflows read from every verify
    // run — fails here rather than on the next morning's run.
    expect(granted['permission-contents']).toBe('read');
    expect(granted['permission-issue-types']).toBe('read');
    expect(granted['permission-organization-projects']).toBe('write');

    // The two CREATION permissions — one per creation apply actually makes — are each gated on
    // `inputs.apply`, so a scheduled or pull-request run cannot hold a token that could create
    // a label or an issue field even if something later called the CLI differently. Every run
    // DOES hold one write: `organization_projects`, asserted as a constant above, which is a
    // read requirement and the only constant write. An unconditional `write` on either of
    // these two would be invisible in every green run, which is exactly why it is asserted
    // rather than reviewed.
    for (const key of ['permission-issues', 'permission-issue-fields']) {
      expect(granted[key], `${key} must be gated on inputs.apply, got '${granted[key]}'`).toMatch(
        /^\$\{\{\s*inputs\.apply\s*&&\s*'write'\s*\|\|\s*'read'\s*\}\}$/,
      );
    }
  });

  it('propagates the CLI exit code, and nothing swallows a red', async () => {
    const jobs = asRecord(asRecord(await doc(REUSABLE))?.['jobs']) ?? {};
    const job = asRecord(jobs['verify']);
    const steps = (job?.['steps'] as unknown[]).map((step) => asRecord(step));

    // Every step that runs the CLI must END by re-raising its status. `::error::` annotates a
    // log and fails nothing at all, so a `case` without the `exit` reads exactly like a
    // working gate while the job goes green over drift.
    const cliSteps = steps
      .filter((step): step is Record<string, unknown> => step !== undefined)
      .filter((step) => asString(step['run']).includes('pnpm dlx'));
    expect(cliSteps.length, 'no step runs the CLI — the rest of this assertion is vacuous').toBeGreaterThan(0);
    for (const step of cliSteps) {
      const run = asString(step['run']);
      const name = asString(step['name'], '(unnamed)');
      expect(run, `${name}: does not re-raise the CLI exit code`).toMatch(/\bexit "\$code"\s*$/);
      // A `case` that annotates but never exits is the shape this guards against.
      expect(run, `${name}: annotates without exiting`).toContain('code=$?');
    }

    // `continue-on-error` anywhere on this job turns every red above into a green job.
    expect(job).not.toHaveProperty('continue-on-error');
    for (const step of steps) {
      expect(step, `step '${asString(step?.['name'], '?')}' sets continue-on-error`).not.toHaveProperty(
        'continue-on-error',
      );
    }
  });
});

describe('devkit-issues-schema-verify — the thin caller', () => {
  it('is one `uses:` job with no inlined logic and no runner (§5, §10)', async () => {
    const parsed = await doc(CALLER);
    const jobs = asRecord(asRecord(parsed)?.['jobs']) ?? {};
    expect(Object.keys(jobs)).toEqual(['issues-schema-verify']);

    const job = asRecord(jobs['issues-schema-verify']);
    expect(job?.['uses']).toBe(LOCAL_REF);
    // A thin caller that inlines logic fails the contract — the first three keys would carry
    // it. `continue-on-error` and `if` carry something worse: neither inlines anything, and
    // both leave a gate that cannot report red — the job either passes whatever the reusable
    // concluded, or never runs. A daily verify nobody can see fail is the failure mode this
    // whole phase exists to prevent.
    for (const forbidden of ['steps', 'runs-on', 'container', 'continue-on-error', 'if']) {
      expect(job, `the caller declares '${forbidden}' — it is no longer thin`).not.toHaveProperty(
        forbidden,
      );
    }
    expect(callerRunnerArgumentProblems(CALLER, parsed).problems).toEqual([]);
  });

  it('satisfies the callee interface it compiles against', async () => {
    const parsed = await doc(CALLER);
    const job = asRecord(asRecord(asRecord(parsed)?.['jobs'])?.['issues-schema-verify']);
    const call: ReusableCall = {
      callerFile: CALLER,
      jobKey: 'issues-schema-verify',
      ref: LOCAL_REF,
      withKeys: new Set(Object.keys(asRecord(job?.['with']) ?? {})),
      secrets: job?.['secrets'] === 'inherit' ? 'inherit' : new Set(),
    };
    // GitHub rejects an undeclared input at compile and a missing required one at run; both
    // are invisible until something triggers the workflow, which for a `schedule` caller is
    // the next morning.
    expect(validateInterface(call, extractInterface(await doc(REUSABLE)))).toEqual([]);
    expect(call.withKeys).toEqual(new Set(['mode', 'apply', 'version']));
  });

  it('pins a concrete published version, never a range or an expression', async () => {
    const job = asRecord(
      asRecord(asRecord(await doc(CALLER))?.['jobs'])?.['issues-schema-verify'],
    );
    const version = asRecord(job?.['with'])?.['version'];
    expect(typeof version).toBe('string');
    expect(version as string).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('keeps that pin VISIBLE to Renovate (`portfolio/rules/devops/cicd.md` §5)', async () => {
    // A pinned literal nothing tracks is a pin that rots. Renovate's built-in
    // `github-actions` manager reads `uses:` refs and NOT a reusable workflow's `with:`
    // inputs, so this pin needs the custom manager in `configs/renovate/default.json` — and
    // the manager is a regex against a path and a spelling, either of which an innocuous
    // edit on either side can break silently. This test is what tells you it broke.
    const renovate = JSON.parse(
      await readFile(path.join(DEVKIT_ROOT, 'configs', 'renovate', 'default.json'), 'utf8'),
    ) as { customManagers?: unknown };
    const managers = Array.isArray(renovate.customManagers) ? renovate.customManagers : [];
    const manager = managers
      .map((entry) => asRecord(entry))
      .find((entry) => asString(entry?.['depNameTemplate']) === '@galanov-and-co/issues');
    expect(manager, 'no Renovate custom manager claims `@galanov-and-co/issues`').toBeDefined();

    // The package lives on GitHub Packages; npm's public registry has no such name, and a
    // manager pointed at the default registry reports nothing rather than failing loudly.
    expect(manager?.['datasourceTemplate']).toBe('npm');
    expect(manager?.['registryUrlTemplate']).toBe('https://npm.pkg.github.com');

    // The manager's own `fileMatch` must still select the caller. Renovate anchors these on
    // the repository-relative path, so this is evaluated the same way Renovate evaluates it.
    const callerPath = `.github/workflows/${CALLER}`;
    const fileMatch = (manager?.['fileMatch'] as string[] | undefined) ?? [];
    expect(
      fileMatch.some((pattern) => new RegExp(pattern).test(callerPath)),
      `no fileMatch pattern selects ${callerPath}; Renovate would never open the file`,
    ).toBe(true);

    // And the `matchStrings` must still CAPTURE the version the caller actually carries. This
    // is the half that a comment cannot keep true: reword the caller's `version: "1.1.0"`
    // line and the regex matches nothing while every other test stays green.
    const job = asRecord(
      asRecord(asRecord(await doc(CALLER))?.['jobs'])?.['issues-schema-verify'],
    );
    const version = asString(asRecord(job?.['with'])?.['version']);
    const body = await text(CALLER);
    const matchStrings = (manager?.['matchStrings'] as string[] | undefined) ?? [];
    const captured = matchStrings.flatMap((pattern) =>
      [...body.matchAll(new RegExp(pattern, 'g'))].map((m) => m.groups?.['currentValue']),
    );
    expect(
      captured,
      `Renovate captures ${JSON.stringify(captured)} from the caller, but the pin is ${version}`,
    ).toContain(version);
  });

  it('passes `pending` on pull_request ALONE — strict everywhere else (D17)', async () => {
    const parsed = await doc(CALLER);
    const on = triggers(asRecord(parsed));
    // All four triggers present, or the claim below is about a workflow that does not run.
    expect(Object.keys(on).sort()).toEqual([
      'pull_request',
      'push',
      'schedule',
      'workflow_dispatch',
    ]);

    const job = asRecord(asRecord(asRecord(parsed)?.['jobs'])?.['issues-schema-verify']);
    const mode = withInput(job, 'mode');

    // The expression must key on `github.event_name` and name `pull_request` as the only
    // branch reaching `pending`. Asserted structurally rather than by substring: the ternary
    // has to be the right way round, and `'pending'` must sit on the pull-request side.
    const ternary =
      /^\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*&&\s*'pending'\s*\|\|\s*'strict'\s*\}\}$/;
    expect(
      mode,
      'mode must be `pending` only when github.event_name == pull_request; the inverse ' +
        'ordering tolerates additions on main, which is exactly what D17 forbids',
    ).toMatch(ternary);

    // Apply is dispatch-only, and by the same construction: on any other event the
    // expression is false whatever `inputs` holds, so a scheduled run cannot mutate the store.
    const apply = withInput(job, 'apply');
    expect(apply).toMatch(
      /^\$\{\{\s*github\.event_name\s*==\s*'workflow_dispatch'\s*&&\s*inputs\.apply\s*\|\|\s*false\s*\}\}$/,
    );

    // The callee's own second guard, independent of the caller: it refuses `pending` on a
    // non-pull-request event. A caller is one file; this is the one that cannot be edited
    // around by a future second caller.
    const body = await text(REUSABLE);
    expect(body).toMatch(/mode 'pending' was passed on a/);
  });

  it('filters on `packages/issues/**` and the reusable, not the schema file alone', async () => {
    const on = triggers(asRecord(await doc(CALLER)));
    const FILTER = ['packages/issues/**', '.github/workflows/gco-issues-schema-verify.yml'];
    expect(asRecord(on['pull_request'])?.['paths']).toEqual(FILTER);
    expect(asRecord(on['push'])?.['paths']).toEqual(FILTER);
    // `push` is restricted to `main`: an unrestricted push trigger would run STRICT on every
    // pull-request branch and go red on exactly the additions the `pull_request` run exists
    // to tolerate.
    expect(asRecord(on['push'])?.['branches']).toEqual(['main']);
    // The daily run is the gate Phases 4 and 5 depend on; without it drift surfaces whenever
    // a human next reads a board.
    expect(on['schedule']).toBeTruthy();
  });

  it('carries its own concurrency block, and never cancels a run that may be applying', async () => {
    const concurrency = asRecord(asRecord(await doc(CALLER))?.['concurrency']);
    expect(typeof concurrency?.['group']).toBe('string');
    expect(concurrency?.['cancel-in-progress']).toBe(false);
  });
});

describe('negative — the thin-caller rules reject what they claim to', () => {
  const iface = extractInterface({
    on: {
      workflow_call: {
        inputs: { version: { type: 'string', required: true }, mode: { type: 'string', default: 'strict' } },
        secrets: { GCO_APP_PRIVATE_KEY: { required: true } },
      },
    },
  });

  it('flags a caller that omits the required version and mistypes an input', () => {
    const problems = validateInterface(
      {
        callerFile: 'x.yml',
        jobKey: 'verify',
        ref: LOCAL_REF,
        withKeys: new Set(['moed']),
        secrets: new Set(),
      },
      iface,
    );
    expect(problems).toContain("undeclared input 'moed'");
    expect(problems).toContain("missing required input 'version'");
    expect(problems).toContain("missing required secret 'GCO_APP_PRIVATE_KEY'");
  });

  it('flags a caller that selects a runner', () => {
    const { problems, callsSeen } = callerRunnerArgumentProblems('x.yml', {
      jobs: { verify: { uses: LOCAL_REF, with: { version: '1.1.0', 'runs-on': 'ubuntu-latest' } } },
    });
    // Non-vacuity: the audit must have SEEN the call, or an empty problem list means nothing.
    expect(callsSeen).toBe(1);
    expect(problems).toEqual(["x.yml#verify: passes forbidden runner-selection argument 'runs-on'"]);
  });

  it('flags a reusable that offers a runner-selection input', () => {
    expect(
      reusableRunnerInputProblems('y.yml', {
        on: { workflow_call: { inputs: { 'runner-label': { type: 'string' } } } },
      }),
    ).toEqual(["y.yml: workflow_call declares forbidden runner-selection input 'runner-label'"]);
  });
});
