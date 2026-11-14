/**
 * structure structural — secrets/env tier alignment + wiki-catalog guidance
 * (secrets-management plan, Phase 3).
 *
 * Proves the scaffolder emits env templates aligned to the portfolio tier model
 * (`portfolio/rules/secrets.md`) and starter guidance pointing the owner at the
 * product's values-free gco-wiki secrets listing:
 *
 *  - frontend `.env.example` — public config stays inline; the deploy/CI
 *    secrets (`GH__CI__LIGHTHOUSE_CI_TOKEN`, `GOOGLE__CI__PSI_R_TOKEN`) are referenced by
 *    NAME only (no local blank fill-in) with a pointer to the wiki secrets doc.
 *  - mobile `.env.example` — `EXPO_PUBLIC_*` public config inline; runtime
 *    secrets pointed at `expo-secure-store` + the wiki secrets doc.
 *  - worker `.dev.vars.example` — runtime-secret keys by name, no values;
 *    production values noted as Cloudflare Worker secrets + the wiki secrets doc.
 *  - README — guidance to author `<product>/overview/config-and-secrets.md` in gco-wiki and
 *    onboard the product as a wiki member.
 *  - NO per-repo `SECRETS.md` is emitted anywhere.
 *  - NO secret VALUES appear in any emitted env template.
 *
 * Scope note: the born-compliant CI *workflow* assertions (shared secrets by
 * reference, `env`/`vars` public config, `secrets: inherit`, packages-read) are
 * owned by the plan's Phase 4.5 acceptance, NOT here.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaCreate,
  getScenario,
  listScaffoldFiles,
  scaffoldHas,
  type GeneratedScaffold,
} from '../harness/index.js';

/** The product-listing pointer every aligned template + the README must carry. */
const WIKI_SECRETS_POINTER = 'overview/config-and-secrets.md';

/**
 * Active (uncommented) `KEY=value` assignments in an env/dotenv file, as
 * `{ key, value }`. Comment lines (`#`) and blank lines are ignored — a secret
 * "referenced by name" lives in a comment and must NOT show up here.
 */
function activeAssignments(content: string): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = [];
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (m) out.push({ key: m[1]!, value: m[2]!.trim() });
  }
  return out;
}

function activeKeys(content: string): string[] {
  return activeAssignments(content).map((a) => a.key);
}

describe('structure — secrets env-template alignment + wiki-catalog guidance [structure]', () => {
  const scaffolds = new Map<string, GeneratedScaffold>();

  beforeAll(async () => {
    // Three lightweight, install-free scaffolds — one per component type that
    // owns an env template, none needing the Go toolchain.
    for (const slug of ['frontend-only', 'single-worker', 'mobile-only']) {
      scaffolds.set(
        slug,
        await generateViaCreate(getScenario(slug), { generateLockfile: false }),
      );
    }
  });

  afterAll(async () => {
    for (const scaffold of scaffolds.values()) {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  it('frontend .env.example — public config inline; CI secrets by-name only + wiki pointer', async () => {
    const dir = scaffolds.get('frontend-only')!.projectDir;
    const content = await readFile(
      path.join(dir, 'frontend/main/.env.example'),
      'utf-8',
    );

    // Public config stays inline (as commented, copy-ready overrides).
    expect(content).toContain('STANDALONE_DEV');

    // The deploy/CI secrets are named for discoverability…
    expect(content).toContain('GH__CI__LIGHTHOUSE_CI_TOKEN');
    expect(content).toContain('GOOGLE__CI__PSI_R_TOKEN');

    // …but are NOT presented as fill-in-locally blanks (no active assignment).
    const keys = activeKeys(content);
    expect(keys).not.toContain('GH__CI__LIGHTHOUSE_CI_TOKEN');
    expect(keys).not.toContain('GOOGLE__CI__PSI_R_TOKEN');

    // A pointer to the product's values-free gco-wiki secrets listing.
    expect(content).toContain(WIKI_SECRETS_POINTER);

    // No secret VALUES anywhere.
    expect(activeAssignments(content).every((a) => a.value.length === 0)).toBe(true);
  });

  it('mobile .env.example — EXPO_PUBLIC_* inline; runtime secrets pointed at secure-store + wiki', async () => {
    const dir = scaffolds.get('mobile-only')!.projectDir;
    const content = await readFile(
      path.join(dir, 'mobile/app/.env.example'),
      'utf-8',
    );

    // Public config is inline.
    expect(content).toContain('EXPO_PUBLIC_API_ORIGIN');
    expect(activeKeys(content).some((k) => k.startsWith('EXPO_PUBLIC_'))).toBe(true);

    // Runtime/on-device secrets are pointed at secure-store, never inlined here.
    expect(content).toContain('expo-secure-store');

    // A pointer to the product's gco-wiki secrets listing.
    expect(content).toContain(WIKI_SECRETS_POINTER);

    // This is the one env template that legitimately carries values, so it is
    // the one place a smuggled secret would hide: every active key must be
    // public config (EXPO_PUBLIC_*), never a deploy/runtime secret.
    expect(activeKeys(content).every((k) => k.startsWith('EXPO_PUBLIC_'))).toBe(true);
  });

  it('worker .dev.vars.example — runtime-secret keys by name, no values, + wiki pointer', async () => {
    const dir = scaffolds.get('single-worker')!.projectDir;
    const rel = 'edge/workers/api/.dev.vars.example';
    expect(await scaffoldHas(dir, rel)).toBe(true);

    const content = await readFile(path.join(dir, rel), 'utf-8');

    // Production values live in Cloudflare Worker secrets (not this file).
    expect(content.toLowerCase()).toContain('worker secret');

    // A pointer to the product's gco-wiki secrets listing.
    expect(content).toContain(WIKI_SECRETS_POINTER);

    // No secret VALUES — any illustrative key is referenced by name only.
    expect(activeAssignments(content).every((a) => a.value.length === 0)).toBe(true);
  });

  it('worker .gitignore — real .dev.vars stays ignored; only the template is re-included', async () => {
    const dir = scaffolds.get('single-worker')!.projectDir;
    const content = await readFile(
      path.join(dir, 'edge/workers/api/.gitignore'),
      'utf-8',
    );

    // The negation is load-bearing: it keeps `.dev.vars.example` committable
    // (and packaged) while a real `.dev.vars` remains ignored. Without both
    // lines, either the template vanishes or a live secret becomes committable.
    expect(content).toContain('.dev.vars');
    expect(content).toContain('!.dev.vars.example');
  });

  it('README — guidance to author the product config-and-secrets catalog + onboard as a member', async () => {
    const dir = scaffolds.get('frontend-only')!.projectDir;
    const readme = await readFile(path.join(dir, 'README.md'), 'utf-8');

    // Points at the product's own values-free catalog (project name is the wiki
    // section name — the generated scaffold's project is 'acceptance-app').
    expect(readme).toContain(`acceptance-app/${WIKI_SECRETS_POINTER}`);
    // Names the centralized corpus + the wiki-member onboarding.
    expect(readme).toContain('gco-wiki');
    expect(readme.toLowerCase()).toContain('secrets');

    // The catalog covers public config too — one list, sensitivity as a column.
    // A README that only ever says "secrets" would send the owner back to the
    // split catalog this convention exists to remove.
    expect(readme.toLowerCase()).toContain('public config');
    // The variables an owner must provision are named, split by plane: SENTRY_ORG
    // is inherited from the org, SENTRY_PROJECT is theirs to set.
    expect(readme).toContain('SENTRY_ORG');
    expect(readme).toContain('SENTRY_PROJECT');
  });

  it('README — packages auth is the org secret; NO per-package grant instructions', async () => {
    const dir = scaffolds.get('frontend-only')!.projectDir;
    const readme = await readFile(path.join(dir, 'README.md'), 'utf-8');

    // The README must NAME the credential. A new repo reads @galanov-and-co/*
    // through the inherited organization secret and needs zero package wiring.
    expect(
      readme,
      'the emitted README does not name GH__CI__PACKAGES_R_TOKEN — an owner hitting a 403 has ' +
        'nothing to look for',
    ).toContain('GH__CI__PACKAGES_R_TOKEN');

    // And it must NOT send the owner back to the retired per-package grant. That
    // instruction was the whole cost this model removes: `packages × repos`
    // manual clicks, paid again for every new repo. Leaving it in the README
    // would have every new project owner dutifully re-doing work that no longer
    // does anything.
    const retired = [
      'Manage Actions access',
      'Actions repository access',
      'Add repository',
    ].filter((phrase) => readme.includes(phrase));
    expect(
      retired,
      `the emitted README still instructs the owner to grant per-package Actions access ` +
        `(${retired.join(', ')}) — that model is retired; CI reads Packages via the ` +
        'inherited organization secret',
    ).toEqual([]);
  });

  it('no per-repo SECRETS.md is emitted in any scaffold', async () => {
    for (const scaffold of scaffolds.values()) {
      const files = await listScaffoldFiles(scaffold.projectDir);
      const offenders = files.filter((f) => path.basename(f) === 'SECRETS.md');
      expect(
        offenders,
        `unexpected SECRETS.md in ${scaffold.scenario.slug}: ${offenders.join(', ')}`,
      ).toEqual([]);
    }
  });
});
