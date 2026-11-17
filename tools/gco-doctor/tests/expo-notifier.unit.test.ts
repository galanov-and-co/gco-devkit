/**
 * UNIT — H1: a repository whose pnpm workspace declares a named catalog containing an
 * `expo` key must carry a `schedule:`-triggered caller of `gco-mobile-expo-adoptable.yml`.
 *
 * WHY THIS RULE IS WORTH ITS OWN TEST FILE. It is the offline half of a heartbeat whose
 * other half is a network check inside the notifier, and its job is a REQUIRED check —
 * so deleting or un-scheduling the notifier cannot merge. A required check that cannot
 * fail is worse than no check, so every row below is written in BOTH directions: the
 * violating tree is observed red, and the compliant tree is observed green against the
 * same fixture.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ProjectManifest } from '../src/manifest.js';
import {
  expoBearingCatalogs,
  expoNotifierRule,
  schedulesTheNotifier,
} from '../src/rules/expo-notifier.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-expo-notifier-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const MANIFEST: ProjectManifest = {
  name: 'demo',
  spec: {
    org: 'galanov-and-co',
    domain: 'demo.dev',
    i18n: { defaultLocale: 'en', locales: ['en'] },
    components: [{ name: 'app', type: 'mobile', path: 'mobile/app' }],
    databases: [],
  },
};

/** A workspace declaring a named catalog that pins `expo` — the rule's trigger. */
const EXPO_WORKSPACE = [
  'packages:',
  '  - mobile/app',
  '',
  'catalog:',
  "  '@expo-google-fonts/fraunces': ^0.4.1",
  '',
  'catalogs:',
  '  expo:',
  '    # derived from the SDK manifest',
  "    expo: '57.0.12'",
  "    expo-router: '~57.0.4'",
  '  mobile:',
  "    eslint: '^9.39.1'",
  '',
].join('\n');

const CALLER = [
  'name: Expo Adoptable SDK',
  '',
  'on:',
  '  schedule:',
  "    - cron: '17 4 * * *'",
  '  workflow_dispatch: {}',
  '',
  'permissions:',
  '  contents: read',
  '  issues: write',
  '  actions: read',
  '',
  'jobs:',
  '  expo-adoptable:',
  '    uses: galanov-and-co/gco-devkit/.github/workflows/gco-mobile-expo-adoptable.yml@v1',
  '    with:',
  '      catalog-name: expo',
  '',
].join('\n');

function write(relative: string, body: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body);
}

describe('expoBearingCatalogs — which named catalogs pin expo', () => {
  it('finds the catalog, past the default-catalog decoy a substring search would hit', () => {
    // `'@expo-google-fonts/fraunces'` sits in the DEFAULT catalog, above `catalogs:`.
    // A rule keyed on the substring `expo` would fire on any repository using an Expo
    // font, which is a false ERROR on a repository that has done nothing wrong.
    expect(expoBearingCatalogs(EXPO_WORKSPACE)).toEqual([{ name: 'expo', line: 8 }]);
  });

  it('does not fire on `expo-`-prefixed keys, only on `expo` itself', () => {
    const text = ['catalogs:', '  mobile:', "    expo-router: '~57.0.4'", ''].join('\n');
    expect(expoBearingCatalogs(text)).toEqual([]);
  });

  it('does not fire on an `expo` entry in the DEFAULT catalog', () => {
    // The notifier reads a NAMED catalog. An `expo` key in the unnamed `catalog:` is a
    // different (and unsupported) shape, and requiring a notifier for it would be
    // requiring a caller the notifier could not serve.
    const text = ['catalog:', "  expo: '57.0.12'", ''].join('\n');
    expect(expoBearingCatalogs(text)).toEqual([]);
  });

  it('finds every bearing catalog when a repository declares more than one', () => {
    const text = [
      'catalogs:',
      '  app-a:',
      "    expo: '57.0.12'",
      '  tooling:',
      "    eslint: '^9.39.1'",
      '  app-b:',
      "    expo: '56.0.20'",
      '',
    ].join('\n');
    expect(expoBearingCatalogs(text).map((entry) => entry.name)).toEqual(['app-a', 'app-b']);
  });

  it('returns nothing for a workspace with no catalogs block at all', () => {
    expect(expoBearingCatalogs('packages:\n  - api\n')).toEqual([]);
  });
});

describe('schedulesTheNotifier — both halves are required', () => {
  it('accepts a scheduled caller', () => {
    expect(schedulesTheNotifier(CALLER)).toBe(true);
  });

  it('REFUSES a caller with no schedule — a workflow_dispatch-only caller never fires', () => {
    expect(schedulesTheNotifier(CALLER.replace(/  schedule:\n.*\n/, ''))).toBe(false);
  });

  it('REFUSES a scheduled workflow that calls something else', () => {
    expect(
      schedulesTheNotifier(CALLER.replace('gco-mobile-expo-adoptable.yml', 'gco-doctor.yml')),
    ).toBe(false);
  });

  it('ignores a COMMENTED-OUT caller — the commonest way a schedule is disabled', () => {
    const commented = CALLER.split('\n')
      .map((line) => (line.includes('schedule') || line.includes('cron') ? `# ${line}` : line))
      .join('\n');
    expect(schedulesTheNotifier(commented)).toBe(false);
  });

  it('accepts a caller pinned to a SHA rather than @v1', () => {
    // The rule asks whether the notifier is SCHEDULED, not which ref it is pinned to.
    expect(schedulesTheNotifier(CALLER.replace('@v1', '@0123456789abcdef'))).toBe(true);
  });
});

describe('the rule end to end, on a real tree', () => {
  it('ERRORS on an expo-bearing catalog with no scheduled caller', async () => {
    write('pnpm-workspace.yaml', EXPO_WORKSPACE);
    write('.github/workflows/ci.yml', 'name: CI\non:\n  pull_request:\njobs: {}\n');

    const results = await expoNotifierRule.run(root, MANIFEST);
    expect(results).toHaveLength(1);
    expect(results[0]!.severity).toBe('error');
    expect(results[0]!.file).toBe('pnpm-workspace.yaml');
    expect(results[0]!.message).toContain('catalogs.expo');
    // The action must be actionable: it names the workflow and the three scopes, because a
    // repository failing this rule has neither. It must ALSO not send the operator to
    // create a label: the producer label was retired with the label set, the notifier
    // applies none, and an action that still asked for one would be a prerequisite nothing
    // enforces and nothing needs.
    expect(results[0]!.action).toContain('gco-mobile-expo-adoptable.yml@v1');
    expect(results[0]!.action).toContain('issues: write');
    expect(results[0]!.action).not.toContain('gh label create');
    expect(results[0]!.action).not.toContain('expo-sdk');
  });

  it('is GREEN once the scheduled caller is added — the same tree, one file apart', async () => {
    write('pnpm-workspace.yaml', EXPO_WORKSPACE);
    write('.github/workflows/ci.yml', 'name: CI\non:\n  pull_request:\njobs: {}\n');
    expect(await expoNotifierRule.run(root, MANIFEST)).toHaveLength(1);

    write('.github/workflows/expo-adoptable.yml', CALLER);
    expect(await expoNotifierRule.run(root, MANIFEST)).toEqual([]);
  });

  it('ERRORS again if the schedule is removed from an existing caller', async () => {
    write('pnpm-workspace.yaml', EXPO_WORKSPACE);
    write('.github/workflows/expo-adoptable.yml', CALLER);
    expect(await expoNotifierRule.run(root, MANIFEST)).toEqual([]);

    // Un-scheduling is the quiet failure the rule exists to catch: the file is still
    // there, the caller still resolves, and it never runs again.
    write(
      '.github/workflows/expo-adoptable.yml',
      CALLER.replace("  schedule:\n    - cron: '17 4 * * *'\n", ''),
    );
    expect(await expoNotifierRule.run(root, MANIFEST)).toHaveLength(1);
  });

  it('says nothing about a repository with no expo-bearing catalog', async () => {
    write('pnpm-workspace.yaml', 'packages:\n  - api\n\ncatalog:\n  typescript: ^6.0.0\n');
    expect(await expoNotifierRule.run(root, MANIFEST)).toEqual([]);
  });

  it('says nothing about a repository with no pnpm workspace at all', async () => {
    expect(await expoNotifierRule.run(root, MANIFEST)).toEqual([]);
  });

  it('says nothing about a repository with no .github/workflows directory and no catalog', async () => {
    write('pnpm-workspace.yaml', 'packages:\n  - api\n');
    expect(await expoNotifierRule.run(root, MANIFEST)).toEqual([]);
  });

  it('reports ONE finding per bearing catalog, so a second app is not hidden by the first', async () => {
    write(
      'pnpm-workspace.yaml',
      ['catalogs:', '  app-a:', "    expo: '57.0.12'", '  app-b:', "    expo: '56.0.20'", ''].join(
        '\n',
      ),
    );
    const results = await expoNotifierRule.run(root, MANIFEST);
    expect(results).toHaveLength(2);
    expect(results.map((result) => result.message)).toEqual([
      expect.stringContaining('catalogs.app-a'),
      expect.stringContaining('catalogs.app-b'),
    ]);
  });
});

describe('registration — live, and asserted so the deferral cannot come back', () => {
  it('IS in the runner, now that the scheduled caller it requires ships with the scaffold', async () => {
    // THE ORDERING CONSTRAINT, AND ITS DISCHARGE, ASSERTED RATHER THAN COMMENTED. This
    // rule errors on any repository whose workspace pins `expo` in a named catalog with
    // no scheduled caller of `gco-mobile-expo-adoptable.yml`, and EVERY scaffold
    // `create-gco-app` emitted with a mobile component was in that state until the
    // caller template shipped. Registering it before that turned devkit's own acceptance
    // suite red on a scaffold that had done nothing wrong (observed: `run-root-checks >
    // gco-doctor — PASSES once placeholders are replaced`).
    //
    // This assertion was `not.toContain` for exactly as long as that held. Inverting it
    // alongside the caller template was correct but INSUFFICIENT, and the gap is worth
    // recording: the caller is gated on a mobile component while `catalogs:` was emitted
    // unconditionally, so registering the rule made every NON-mobile scaffold fail
    // instead. The precondition is met by `dependencies/named-catalogs.ts` deriving both
    // the catalog and the caller from one condition — not by the caller existing.
    const { rules } = await import('../src/runner.js');
    expect(rules.map((rule) => rule.name)).toContain('expo-notifier');
  });

  it('is nonetheless a complete, runnable rule — not a stub parked behind the deferral', () => {
    // The deferral was always about WHEN it runs, never about whether it works.
    // Everything above this describe block exercises the real implementation; this pins
    // the shape the runner accepts, which is what made flipping the registration a
    // one-line change rather than a rewrite.
    expect(expoNotifierRule.name).toBe('expo-notifier');
    expect(typeof expoNotifierRule.run).toBe('function');
  });
});
