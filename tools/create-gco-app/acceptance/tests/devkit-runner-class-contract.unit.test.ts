/**
 * UNIT — every job in a `gco-*` reusable is classified (DA-3), no routable job
 * carries a write-scoped built-in token (DE-13), every reusable declares its
 * `permissions:` explicitly, and no caller that opts into the fleet inherits
 * secrets (plan steps 5.10 / 5.10a).
 *
 * WHY A UNIT TEST AND NOT A LINT RULE. `eslint` is invoked by NO gco-devkit
 * workflow, so a lint rule enforces nothing on a pull request here. This file
 * sits beside `devkit-reusable-workflow-contract.unit.test.ts` — registered per
 * `devkit/rules/reusable-workflows.md` §5 — where the default `pnpm test`, and so
 * `devkit-ci.yml`, runs it on every PR.
 *
 * WHY A GATE AT ALL. A classification only a human applies is not a control. The
 * failure mode it prevents is the quiet one: a credential-bearing job routed onto
 * a persistent, Docker-privileged, shared host produces no red check and no
 * visible symptom — DA-7's whole argument is that the compromise is invisible
 * until it is a production one.
 *
 * Leaf imports only (`harness/runner-class.js`, `harness/reusable-contract.js`),
 * never `harness/index.js`: the barrel drags `capabilities`, `shared-scaffolds`
 * and `live-stack` into the default `pnpm test` graph, under a run that declares
 * no `GCO_ACCEPTANCE_CAPS`.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  asRecord,
  interfaceFor,
  refFilename,
} from '../harness/reusable-contract.js';
import {
  classNameOf,
  de13WriteScopes,
  jobRoutings,
  validateCallerOptIn,
  validateJobRouting,
  validateTokenReach,
  type CallerCall,
  type JobRouting,
} from '../harness/runner-class.js';

const WORKFLOWS = path.join(DEVKIT_ROOT, '.github', 'workflows');

async function workflowFiles(prefix: string): Promise<string[]> {
  const all = await readdir(WORKFLOWS);
  return all.filter((f) => f.startsWith(prefix) && f.endsWith('.yml')).sort();
}

async function readWorkflow(file: string): Promise<{ text: string; doc: unknown }> {
  const text = await readFile(path.join(WORKFLOWS, file), 'utf-8');
  return { text, doc: parseYaml(text) as unknown };
}

/** A job's effective permissions: a job-level block overrides the workflow one. */
function effectivePerms(doc: unknown, jobKey: string): unknown {
  const root = asRecord(doc);
  const job = asRecord(asRecord(root?.['jobs'])?.[jobKey]);
  return job?.['permissions'] ?? root?.['permissions'];
}

describe('gco-* reusables — every job is classified (5.10)', () => {
  it('the derivation reads real files — 26 reusables carrying 51 jobs', async () => {
    // The tripwire that stops everything below from being vacuous. A glob that
    // resolved to nothing would make every `for` loop pass trivially, which is
    // exactly the shape `security-scanning.md` §1 calls out: a gate that reports
    // green having scanned nothing.
    const files = await workflowFiles('gco-');
    expect(files.length, 'no gco-*.yml found — the guard is reading the wrong directory').toBe(26);

    let jobs = 0;
    for (const f of files) {
      const { text } = await readWorkflow(f);
      jobs += jobRoutings(text).length;
    }
    expect(
      jobs,
      'the reusable job count moved — re-derive the classification from the files ' +
        'rather than adjusting this number',
    ).toBe(51);
  });

  it('every job consumes the input or carries a literal plus a class comment', async () => {
    const problems: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { text } = await readWorkflow(f);
      for (const r of jobRoutings(text)) {
        problems.push(...validateJobRouting(r).map((p) => `${f}: ${p}`));
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('no job consuming the input carries a DE-13 write scope', async () => {
    const problems: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { text, doc } = await readWorkflow(f);
      for (const r of jobRoutings(text)) {
        problems.push(
          ...validateTokenReach(r.jobKey, r.consumesInput, effectivePerms(doc, r.jobKey)).map(
            (p) => `${f}: ${p}`,
          ),
        );
      }
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('every gco-* reusable declares an explicit permissions block', async () => {
    // `core/rules/devops/cicd.md` §7, and it is not a style rule:
    // `default_workflow_permissions` is `write` in the organisation and in all
    // eleven repositories, so a workflow with no block receives write access to
    // every scope. This is step 5.0c's second directive, gated rather than stated.
    const missing: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { doc } = await readWorkflow(f);
      if (!asRecord(asRecord(doc)?.['permissions'])) missing.push(f);
    }
    expect(missing, `no explicit permissions: block in ${missing.join(', ')}`).toEqual([]);
  });

  it('a reusable with a portable job declares the runs-on input, and one without does not', async () => {
    // Both directions. A pinned-in-every-job reusable must NOT accept the input:
    // an input invites a caller to override it (DA-3), and a caller that "opts in"
    // to a workflow which silently ignores the value gets a rollout that does
    // nothing while every check passes — harder to notice than a red one.
    for (const f of await workflowFiles('gco-')) {
      const { text, doc } = await readWorkflow(f);
      const routings = jobRoutings(text);
      const declared = asRecord(
        asRecord(asRecord(asRecord(doc)?.['on'])?.['workflow_call'])?.['inputs'],
      );
      const hasInput = Boolean(declared?.['runs-on']);
      const anyPortable = routings.some((r) => r.consumesInput);
      expect(hasInput, `${f}: input/consumer mismatch`).toBe(anyPortable);
      if (hasInput) {
        const spec = asRecord(declared!['runs-on']);
        expect(spec?.['default'], `${f}: runs-on input must default to ubuntu-latest`).toBe(
          'ubuntu-latest',
        );
        expect(spec?.['required'], `${f}: runs-on input must not be required`).toBe(false);
      }
    }
  });

  it('the pinned classes are the four DA-3 names, and every class is represented', async () => {
    const seen = new Map<string, number>();
    for (const f of await workflowFiles('gco-')) {
      const { text } = await readWorkflow(f);
      for (const r of jobRoutings(text)) {
        const name = r.consumesInput ? 'portable' : (classNameOf(r.declaredClass) ?? '<none>');
        seen.set(name, (seen.get(name) ?? 0) + 1);
      }
    }
    // Re-derived from the files, per JOB rather than per workflow file. DA-3's
    // table records 34; DE-13 pins nine more, and 5.4c returns two of those.
    expect(seen.get('portable')).toBe(27);
    expect(seen.get('credential-bearing')).toBe(20);
    expect(seen.get('slot-expensive')).toBe(2);
    expect(seen.get('calibrated')).toBe(1);
    expect(seen.get('architecture-bound')).toBe(1);
    expect(seen.get('<none>')).toBeUndefined();
  });

  it('no gco-* reusable declares a job-level permissions override', async () => {
    // DE-13 and threat-model.md §3 both reason from "the workflow-level block
    // governs every job in the file". That is a property of today's files, not a
    // law — assert it rather than assume it, because a job-level override would
    // silently invalidate the per-file reasoning above.
    const overrides: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { doc } = await readWorkflow(f);
      const jobs = asRecord(asRecord(doc)?.['jobs']) ?? {};
      for (const [k, v] of Object.entries(jobs)) {
        if (asRecord(v)?.['permissions'] !== undefined) overrides.push(`${f}#${k}`);
      }
    }
    expect(overrides, `job-level permissions override in ${overrides.join(', ')}`).toEqual([]);
  });
});

describe('gco-* reusables — every one declares a concurrency group (5.12b)', () => {
  // WHY THIS IS GATED RATHER THAN STATED. `devkit/rules/reusable-workflows.md` §8 has
  // required a block since before this plan, and 12 of 26 did not have one. §8's
  // insufficiency condition was added one pass before this test, and three reusables
  // that DID have a block were still keyed wrongly — two of them (`gco-e2e-ci`,
  // `gco-openapi-ci`) in shapes the scaffolder emits today. A rule that only a human
  // applies is not a control, which is this plan's own thesis applied to itself.
  const REF_ONLY_BY_DESIGN = [
    'gco-check-overrides.yml',
    'gco-cleanup-storage.yml',
    'gco-doctor.yml',
    'gco-osv-scan.yml',
    'gco-release.yml',
  ];

  it('all 26 declare a concurrency block', async () => {
    const missing: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { doc } = await readWorkflow(f);
      if (!asRecord(asRecord(doc)?.['concurrency'])?.['group']) missing.push(f);
    }
    expect(missing, `no concurrency group in ${missing.join(', ')}`).toEqual([]);
  });

  it('only the known one-call-per-repository reusables key on the ref alone', async () => {
    // The tripwire. Inside a CALLED workflow `${{ github.ref }}` resolves to the
    // CALLER's ref, so it is identical across every `strategy.matrix` leg of one
    // calling job AND across two workflows calling the reusable in one run — the
    // second cancels the first. A group may key on the ref alone only where the
    // reusable is invoked once per repository per run, which is a property of how
    // callers use it and cannot be read off the reusable. So it is a LIST, and
    // growing it has to be a deliberate act rather than a default.
    const refOnly: string[] = [];
    for (const f of await workflowFiles('gco-')) {
      const { doc } = await readWorkflow(f);
      const group = asRecord(asRecord(doc)?.['concurrency'])?.['group'];
      if (typeof group !== 'string') continue;
      if (!group.includes('inputs.') && !group.includes('github.workflow')) refOnly.push(f);
    }
    expect(
      refOnly.sort(),
      'a reusable started keying on the ref alone. Inside a called workflow that is the ' +
        "CALLER's ref, so two invocations in one run share it and the second cancels the " +
        'first. Key on the input that distinguishes them, or add it to this list with a ' +
        'reason if it truly cannot be called twice per run',
    ).toEqual(REF_ONLY_BY_DESIGN);
  });
});

describe('gco-* reusables — the rules reject what they claim to (negative)', () => {
  const routing = (over: Partial<JobRouting>): JobRouting => ({
    jobKey: 'build',
    runsOn: "${{ inputs.runs-on || 'ubuntu-latest' }}",
    declaredClass: undefined,
    consumesInput: true,
    ...over,
  });

  it('a literal with no class comment is rejected; one with a class passes', () => {
    expect(
      validateJobRouting(routing({ runsOn: 'ubuntu-latest', consumesInput: false })).join(),
    ).toContain("no '# runner-class:' comment");
    expect(
      validateJobRouting(
        routing({
          runsOn: 'ubuntu-latest',
          consumesInput: false,
          declaredClass: 'architecture-bound',
        }),
      ),
    ).toEqual([]);
  });

  it('a credential-bearing literal that does not name the credential KIND is rejected', () => {
    expect(
      validateJobRouting(
        routing({
          runsOn: 'ubuntu-latest',
          consumesInput: false,
          declaredClass: 'credential-bearing',
        }),
      ).join(),
    ).toContain('which kind'.toUpperCase());
    for (const kind of [
      'credential-bearing (write-capable organisation secret)',
      'credential-bearing (write-scoped built-in token)',
    ]) {
      expect(
        validateJobRouting(
          routing({ runsOn: 'ubuntu-latest', consumesInput: false, declaredClass: kind }),
        ),
      ).toEqual([]);
    }
  });

  it('consuming the input WITHOUT the || coalesce is rejected', () => {
    // The defect this exists for: an empty caller value SUPPRESSES an input's
    // default rather than falling back to it, so `${{ inputs.runs-on }}` alone
    // turns "clear GCO_RUNNER to roll back" into a 24-hour silent queue.
    expect(validateJobRouting(routing({ runsOn: '${{ inputs.runs-on }}' })).join()).toContain(
      'SUPPRESSES',
    );
    expect(validateJobRouting(routing({}))).toEqual([]);
  });

  it("a job declared 'portable' while carrying a literal is rejected", () => {
    expect(
      validateJobRouting(
        routing({ runsOn: 'ubuntu-latest', consumesInput: false, declaredClass: 'portable' }),
      ).join(),
    ).toContain('only one that consumes');
  });

  it('an unknown class name is rejected', () => {
    expect(
      validateJobRouting(
        routing({ runsOn: 'ubuntu-latest', consumesInput: false, declaredClass: 'cheap' }),
      ).join(),
    ).toContain('unknown runner class');
  });

  it('each DE-13 scope pins, and pull-requests: write deliberately does not', () => {
    for (const scope of ['packages', 'contents', 'actions', 'security-events']) {
      // One key per fixture. An earlier draft wrote `{ [scope]: 'write', contents:
      // 'read' }`, where the literal `contents` silently overwrote the computed
      // one and the `contents` iteration asserted nothing.
      expect(
        validateTokenReach('publish', true, { [scope]: 'write' }).join(),
        `${scope}: write must pin a job`,
      ).toContain('credential-bearing');
    }
    // The exclusion, asserted rather than described. `gco-secret-scan` carries
    // exactly this shape and the plan requires it ON the fleet — if this flipped,
    // the cutover would lose its own acceptance test.
    expect(
      validateTokenReach('secret-scan', true, {
        'contents': 'read',
        'pull-requests': 'write',
      }),
    ).toEqual([]);
    // A read scope of the same name does not pin.
    expect(validateTokenReach('build', true, { packages: 'read' })).toEqual([]);
    // And a pinned job may carry any scope at all.
    expect(validateTokenReach('publish', false, { packages: 'write' })).toEqual([]);
  });

  it('de13WriteScopes reports every granted scope, not just the first', () => {
    expect(
      de13WriteScopes({ 'contents': 'write', 'packages': 'write', 'pull-requests': 'write' }).sort(),
    ).toEqual(['contents', 'packages']);
    expect(de13WriteScopes(undefined)).toEqual([]);
  });

  it('jobRoutings binds a class comment to the job it precedes, not a later one', () => {
    // "Nearest above, within the job" rather than "anywhere in the job": a comment
    // left behind by a deleted job must not vouch for the next one.
    const text = [
      'jobs:',
      '  pinned:',
      '    # runner-class: architecture-bound',
      '    runs-on: ubuntu-latest',
      '  unclassified:',
      '    runs-on: ubuntu-latest',
      '',
    ].join('\n');
    const rs = jobRoutings(text);
    expect(rs.map((r) => r.jobKey)).toEqual(['pinned', 'unclassified']);
    expect(rs[0]!.declaredClass).toBe('architecture-bound');
    expect(rs[1]!.declaredClass).toBeUndefined();
    expect(validateJobRouting(rs[1]!).join()).toContain("no '# runner-class:' comment");
  });
});

describe('callers — opting into the fleet bounds secret exposure in the same edit (5.10a)', () => {
  it('no devkit caller passes the runs-on input while inheriting secrets', async () => {
    const problems: string[] = [];
    let callsSeen = 0;

    for (const f of await workflowFiles('devkit-')) {
      const { doc } = await readWorkflow(f);
      const jobs = asRecord(asRecord(doc)?.['jobs']) ?? {};
      for (const [jobKey, rawJob] of Object.entries(jobs)) {
        const job = asRecord(rawJob);
        const ref = typeof job?.['uses'] === 'string' ? job['uses'] : undefined;
        if (!ref) continue;
        const basename = refFilename(ref);
        if (!basename.startsWith('gco-')) continue;
        callsSeen += 1;

        const withRec = asRecord(job?.['with']);
        const rawSecrets = job?.['secrets'];
        const iface = await interfaceFor(
          ref.startsWith('./')
            ? `galanov-and-co/gco-devkit/.github/workflows/${basename}@v1`
            : ref,
        );
        const call: CallerCall = {
          callerFile: f,
          jobKey,
          passesRunsOn: Boolean(withRec && 'runs-on' in withRec),
          secrets:
            rawSecrets === 'inherit'
              ? 'inherit'
              : asRecord(rawSecrets)
                ? new Set(Object.keys(asRecord(rawSecrets)!))
                : undefined,
          declaredSecrets: iface?.secrets ? [...iface.secrets.keys()] : [],
        };
        problems.push(...validateCallerOptIn(call));
      }
    }

    expect(callsSeen, 'no devkit-* caller of a gco-* reusable found — the scan is vacuous')
      .toBeGreaterThan(0);
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('the caller rule rejects inherit and an unmapped secret, and accepts a full map', () => {
    const base: CallerCall = {
      callerFile: 'fe-ci.yml',
      jobKey: 'ci',
      passesRunsOn: true,
      secrets: 'inherit',
      declaredSecrets: ['PACKAGES_READ_TOKEN', 'LHCI_GITHUB_APP_TOKEN'],
    };

    expect(validateCallerOptIn(base).join()).toContain('UNDECLARED');

    expect(
      validateCallerOptIn({ ...base, secrets: new Set(['PACKAGES_READ_TOKEN']) }).join(),
    ).toContain('LHCI_GITHUB_APP_TOKEN');

    // A caller with no secrets block at all is the same defect, not a pass:
    // PACKAGES_READ_TOKEN is `required: false`, so the job runs and degrades.
    expect(validateCallerOptIn({ ...base, secrets: undefined }).join()).toContain(
      'PACKAGES_READ_TOKEN',
    );

    expect(
      validateCallerOptIn({
        ...base,
        secrets: new Set(['PACKAGES_READ_TOKEN', 'LHCI_GITHUB_APP_TOKEN']),
      }),
    ).toEqual([]);

    // A caller that does NOT opt in keeps `secrets: inherit` legitimately — the
    // narrowed `core/rules/secrets.md` §4 preserves the prohibition on explicit
    // mapping for reusables whose jobs all run GitHub-hosted.
    expect(validateCallerOptIn({ ...base, passesRunsOn: false })).toEqual([]);
  });
});
