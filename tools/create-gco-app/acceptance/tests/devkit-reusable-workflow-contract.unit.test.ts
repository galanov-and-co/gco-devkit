/**
 * UNIT — devkit's OWN reusable workflows honour the caller↔callee contract they
 * publish, and the contract's pure rules reject the violations they claim to.
 *
 * WHY THIS IS A UNIT TEST AND NOT AN ACCEPTANCE ONE. Nothing here generates,
 * installs or reads a scaffold. Two of the four assertions read `DEVKIT_ROOT` —
 * devkit's own `.github/workflows/gco-*.yml` — and two exercise pure functions
 * against inlined fixtures. They tested devkit, not the scaffolder, while living
 * in `structure-reusable-workflow-contract.acceptance.test.ts`, where they ran only
 * when someone invoked the acceptance suite by hand. Here they gate every PR.
 *
 * The scaffold-facing half — every EMITTED thin-caller is flat and satisfies its
 * callee's declared interface, across all 14 scenarios — stays in
 * `structure-reusable-workflow-contract`, and both halves share one copy of the rules
 * (`harness/reusable-contract.ts`).
 *
 * Leaf imports only (`harness/reusable-contract.js`, `harness/ci-secrets.js`),
 * never `harness/index.js`: the barrel drags `capabilities`, `shared-scaffolds`
 * and `live-stack` into the default `pnpm test` graph, under a run that declares
 * no `GCO_ACCEPTANCE_CAPS`.
 */

import { describe, expect, it } from 'vitest';
import {
  isFlatDevkitReusableRef,
  interfaceFor,
  validateInterface,
  type WorkflowCallInterface,
} from '../harness/reusable-contract.js';
import {
  devkitReusableRef,
  installingReusables,
  scaffoldEmittableReusables,
} from '../harness/ci-secrets.js';

describe('devkit reusable workflows — the published caller↔callee contract', () => {
  it('interface extraction is real — gco-mobile-deploy declares its 8 inputs + 3 secrets', async () => {
    const iface = await interfaceFor(
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-deploy.yml@v1',
    );
    expect(iface).toBeDefined();
    // `sentry-org` / `sentry-project` are INPUTS, not secrets: they are public
    // config (portfolio/rules/secrets.md §2) fed from the caller's `vars.*`.
    expect([...iface!.inputs.keys()].sort()).toEqual([
      'environment',
      'github-environment',
      'publish-ota',
      'release-tag',
      'sentry-org',
      'sentry-project',
      'service-path',
      'version',
    ]);
    // GH__CI__PACKAGES_R_TOKEN joins the interface because this reusable INSTALLS —
    // it is the organization secret that authenticates the private
    // @galanov-and-co/* read (the built-in token cannot: those packages are
    // unlinked). Each secret is declared under its full name alone (13.1's second
    // release dropped the old names).
    expect(iface!.secrets && [...iface!.secrets.keys()].sort()).toEqual([
      'EXPO__CI__RW_TOKEN',
      'GH__CI__PACKAGES_R_TOKEN',
      'SENTRY__CI__RW_TOKEN',
    ]);
  });

  it('every INSTALLING reusable declares GH__CI__PACKAGES_R_TOKEN as required: false', async () => {
    // The callee half of the transport. `secrets: inherit` cannot be checked
    // statically against a declared interface (the contract checker skips it by
    // design), so this covers the other end: the reusable must DECLARE the
    // secret, or a caller that maps secrets explicitly cannot pass it. Only
    // `secrets: inherit` delivers an undeclared one: every secret the caller can
    // see, and to a job bound to an environment that environment's secrets too
    // (measured by a one-off `secrets: inherit` run in gco-devkit on 2026-11-13: a
    // reusable read an undeclared secret of the environment its job bound).
    //
    // `required: false` is not a style choice. A `required: true` would fail
    // EVERY caller that does not inherit — and destroy the `github.token`
    // fallback that is the one-step backout.
    //
    // THE THREE SECURITY-SCAN REUSABLES ARE DELIBERATELY ABSENT, and the reason
    // is a property of their bodies rather than a category exemption:
    // `gco-semgrep.yml`, `gco-osv-scan.yml` and `gco-secret-scan.yml` install
    // nothing — no `pnpm install` (the npm route) and no `docker/login-action`
    // (the GHCR route). Each delegates its whole scan to a project `pnpm scan:*`
    // script that runs a pinned public image, so no dependency tree is ever
    // resolved. That absence is now DERIVED rather than asserted in prose, and
    // the assertion below pins it.
    //
    // THE SET IS READ OFF DISK, NOT LISTED. It used to be a 13-element literal
    // closed by `expect(installing.length).toBe(13)` — a count of a literal,
    // which cannot fail for any state of the repo. Both halves now come from the
    // filesystem: which reusables the scaffolder can emit a caller for (its
    // workflow templates) and which of those read a private
    // `@galanov-and-co/*` artifact (`reusableReadsPackages`, walking into
    // composite actions). Delete a reusable, stop emitting a caller for one, or
    // remove the `pnpm install` from one, and the count moves.
    const installing = await installingReusables();

    for (const file of installing) {
      const iface = await interfaceFor(devkitReusableRef(file));
      expect(iface, `${file}: no workflow_call interface`).toBeDefined();
      const declared = iface!.secrets?.get('GH__CI__PACKAGES_R_TOKEN');
      expect(
        declared,
        `${file} installs @galanov-and-co/* but does not declare GH__CI__PACKAGES_R_TOKEN — ` +
          'a caller that maps secrets explicitly can pass only a declared one',
      ).toBeDefined();
      expect(
        declared?.required ?? false,
        `${file}: GH__CI__PACKAGES_R_TOKEN must be required: false — a required secret breaks ` +
          'every non-inheriting caller and removes the github.token backout',
      ).toBe(false);
    }

    // The tripwire. 17 is what the derivation currently yields; a shrunk set
    // means a reusable was deleted, stopped being emitted, or stopped
    // installing, and a grown one means a new installer needs the declaration
    // above. Either way the list must be re-derived deliberately, not silently.
    //
    // 13 -> 14: `gco-workers-deploy.yml` joined, through the same transitive
    // branch as `gco-website-vrt-baselines.yml` below. `apply-d1-migrations`
    // gained a `pnpm install`, because without one wrangler is absent, and
    // wrangler-action then falls back to `npm i wrangler@4` — which cannot parse
    // the workspace's `catalog:` specifiers and took the whole staging deploy
    // down. This test caught the arrival and is why the secret is declared.
    //
    // 14 -> 15: `gco-website-deploy-production.yml` joined. Its opt-in pseudo-locale
    // scan job installs the product to run `gco-i18n pseudo-scan`, so it declares the
    // secret; the deploy job beside it still installs nothing.
    //
    // 15 -> 16: `gco-postgres-ci.yml` joined. A Postgres database package's caller runs it, and it
    // installs the package to run `postgres-migrate generate --check`.
    //
    // 16 -> 17: `gco-ui-library-ci.yml` joined, which installs the project to check its UI library.
    expect(
      installing,
      'the set of scaffold-reachable INSTALLING reusables changed — re-derive it, ' +
        'do not adjust the count',
    ).toHaveLength(17);

    // the derivation must be doing real work in BOTH directions, or the
    // count above is a tautology wearing a function call.
    const emittable = await scaffoldEmittableReusables();
    expect(
      emittable.length,
      'no gco-*.yml ref was found in the workflow templates — the scan is reading ' +
        'the wrong directory and everything below it is vacuous',
    ).toBeGreaterThan(installing.length);
    // The transitive branch: this one installs only THROUGH the build-website
    // composite, so a derivation that read the reusable's own body alone would
    // miss it and the loop would never check it.
    expect(installing).toContain('gco-website-vrt-baselines.yml');
    // The excluded set, as an assertion rather than a paragraph. The three
    // scanners delegate to a project `pnpm scan:*` script running a pinned
    // public image, so no dependency tree is ever resolved.
    //
    // `gco-mobile-expo-adoptable.yml` joined them when the scaffolder started
    // emitting a caller for it, and it is the reason the installing predicate
    // had to stop being a bare substring match: its body and its composite
    // action each carry the phrase `pnpm install` inside a COMMENT saying they
    // run none, so the old predicate classified it as an installer and demanded
    // it declare a registry secret it must never receive. Its script is
    // dependency-free by construction — `node:` builtins plus global `fetch`.
    for (const scanner of [
      'gco-semgrep.yml',
      'gco-osv-scan.yml',
      'gco-secret-scan.yml',
      'gco-mobile-expo-adoptable.yml',
    ]) {
      expect(emittable, `${scanner} must be reachable for its exclusion to mean ` +
        'anything').toContain(scanner);
      expect(
        installing,
        `${scanner} installs nothing and must NOT be in the installing set`,
      ).not.toContain(scanner);
    }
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
  });});
