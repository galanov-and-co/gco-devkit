/**
 * T1 structural — the pnpm-workspace maturity gate + its Expo-coupled exemption
 * (execution plan §6.2, §6.4; design §9 T1 row).
 *
 * The scaffolded workspace ships a 7-day supply-chain maturity gate
 * (`minimumReleaseAge: 10080`) with a narrow `minimumReleaseAgeExclude`. This
 * file asserts the emitted exclude list is EXACTLY the first-party wildcard plus
 * the source-derived Expo-coupled catalog subset — the whole point of the
 * exemption:
 *
 *  1. the real gate is kept (`minimumReleaseAge: 10080`), not relaxed;
 *  2. the exclude list == `['@galanov-and-co/*', ...expoCoupledExemptions]`, so it
 *     tracks the source catalog and regenerates on an SDK bump with no edits;
 *  3. CONTAINMENT — the only wildcards emitted are first-party publisher
 *     namespaces (`@galanov-and-co/*`, `@expo/*`, `expo-*`); no `react-native-*`
 *     glob, so a community `react-native-<x>` an app adds later stays gated;
 *  4. the gated tooling/test packages that sit in `catalog:mobile` (eslint, jest,
 *     the React types, RTL, react-test-renderer) are NOT exempt.
 *
 * Asserted on BOTH `create` and `add` entry points (the exclude block is a
 * root-config emission — add-path parity guards against a divergent root
 * re-render). STRUCTURAL only (Phase 1 generate, no install) — cheap, always-run.
 *
 * The expected exemption set is read from the SAME source-of-truth the scaffolder
 * renders from (`getDependencySources().expoCoupledExemptions`), so this test can
 * never go stale on an Expo SDK version bump — it validates propagation, not a
 * frozen literal.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  readYamlFile,
  type GeneratedScaffold,
} from '../harness/index.js';
import { getDependencySources } from '../../src/dependencies/sources.js';

// Tooling/test packages that live in catalog:mobile for version-isolation but
// are NOT Expo-coupled — they MUST keep the maturity buffer.
const GATED = [
  'eslint',
  'jest',
  '@types/jest',
  '@types/react',
  '@testing-library/react-native',
  'react-test-renderer',
];

interface WorkspaceMaturity {
  minimumReleaseAge?: number;
  minimumReleaseAgeExclude?: string[];
}

describe('T1 — workspace maturity gate + Expo-coupled exemption (mobile-only, create + add) [T1]', () => {
  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('mobile-only');
    created = await generateViaCreate(scenario, { generateLockfile: false });
    added = await generateViaAdd(scenario, { generateLockfile: false });
  }, 6 * 60_000);

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  for (const mode of ['create', 'add'] as const) {
    describe(`${mode}-built`, () => {
      const get = () => (mode === 'create' ? created : added);

      it('keeps the real 7-day maturity gate (minimumReleaseAge: 10080)', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        expect(ws?.minimumReleaseAge, `${mode}: gate must not be relaxed`).toBe(10080);
      });

      it('exclude == first-party wildcard + source-derived exemption set', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        const exemptions = (await getDependencySources()).expoCoupledExemptions;
        expect(ws?.minimumReleaseAgeExclude).toEqual([
          '@galanov-and-co/*',
          ...exemptions,
        ]);
      });

      it('CONTAINMENT — wildcards are only first-party publisher namespaces; no react-native-* glob', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        const exclude = ws?.minimumReleaseAgeExclude ?? [];
        // The locked npm org SCOPES `@galanov-and-co/*` (ours), `@expo/*` and
        // `@react-native/*` — registry-enforced, so a glob cannot admit a third
        // party — plus Expo's `expo-*` module prefix. Nothing else globbed.
        expect(exclude.filter((e) => e.includes('*')).sort()).toEqual([
          '@expo/*',
          '@galanov-and-co/*',
          '@react-native/*',
          'expo-*',
        ]);
        // Community-open react-native PREFIX is NEVER globbed — a scope is not
        // a prefix, and this one is published into by the whole ecosystem.
        expect(exclude, `${mode}: react-native-* must not be globbed`).not.toContain(
          'react-native-*',
        );
      });

      it('gated tooling/test packages are NOT exempt', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        const exclude = ws?.minimumReleaseAgeExclude ?? [];
        for (const gated of GATED) {
          expect(exclude, `${mode}: ${gated} must stay gated`).not.toContain(gated);
        }
      });

      it('react/react-dom (shared with default catalog) are NOT exempt', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        const exclude = ws?.minimumReleaseAgeExclude ?? [];
        // Exempting them by name would strip the buffer from the default catalog
        // too (pnpm's exclude is global by package name).
        for (const shared of ['react', 'react-dom']) {
          expect(exclude, `${mode}: ${shared} must stay gated (shared)`).not.toContain(shared);
        }
      });

      it('exempts the Expo publisher globs + EXACT coupled names outside them', async () => {
        const ws = (await readYamlFile(
          get().projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        const exclude = ws?.minimumReleaseAgeExclude ?? [];
        // Publisher globs (cover expo + transitive) + exact names for the coupled
        // packages outside the Expo namespaces (RN family, @sentry, *-expo tooling).
        for (const name of ['expo', '@expo/*', 'expo-*', 'react-native', 'jest-expo', '@sentry/react-native']) {
          expect(exclude, `${mode}: ${name} must be exempt`).toContain(name);
        }
        // expo-* satellites ride the glob, not a literal entry.
        expect(exclude, `${mode}: expo-router rides the glob`).not.toContain('expo-router');
      });
    });
  }
});
