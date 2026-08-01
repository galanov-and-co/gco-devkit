import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findNativeSpecMismatches } from './bundled-natives.js';
import { getDependencySources } from './sources.js';

/**
 * `catalog:mobile` must state, for every native it pins, exactly what the pinned
 * Expo SDK blesses. expo-doctor is the downstream check and it runs in a real
 * scaffold — minutes of install, and only after a release. This is the same
 * assertion in milliseconds, offline, over the source of truth.
 *
 * The derivation chain, with no hand-written version anywhere in it:
 *
 *   catalog:mobile pins `expo` EXACTLY
 *     → create-gco-app installs that same `expo` as a devDependency
 *       → whose `bundledNativeModules.json` is what expo-doctor compares against
 *         → which is what every other native pin in the catalog must state.
 *
 * The `expo` devDependency exists ONLY for this read, exactly as the
 * `react-native` devDependency exists only for `android-api-level.test.ts`. Both
 * are frozen in `renovate.json`: left to the shared preset Renovate would bump
 * the mirror on its own schedule while the catalog stayed put, inverting the
 * source-of-truth relationship. Reinstall it rather than deleting this test.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');

/**
 * Locate the INSTALLED expo. Resolved by path rather than `require.resolve`
 * because `bundledNativeModules.json` sits outside the package's `exports` map.
 * Missing means the devDependency is gone — throw; a guard that silently skips
 * is worse than no guard.
 */
function resolveExpoDir(): string {
  const candidates = [
    path.join(PACKAGE_ROOT, 'node_modules/expo'),
    path.join(REPO_ROOT, 'node_modules/expo'),
  ];

  const found = candidates.find((candidate) =>
    existsSync(path.join(candidate, 'bundledNativeModules.json')),
  );
  if (!found) {
    throw new Error(
      'Unable to locate expo/bundledNativeModules.json. The `expo` devDependency of ' +
        'create-gco-app exists ONLY so this guard can read the SDK-blessed native ' +
        'versions offline — reinstall it rather than deleting this test. ' +
        `Checked: ${candidates.join(', ')}`,
    );
  }

  return found;
}

async function readJson<T>(filePath: string): Promise<T> {
  return JSON.parse(await readFile(filePath, 'utf-8')) as T;
}

async function readInstalledExpoVersion(): Promise<string> {
  const { version } = await readJson<{ version?: string }>(
    path.join(resolveExpoDir(), 'package.json'),
  );

  if (!version) {
    throw new Error(`No \`version\` in ${path.join(resolveExpoDir(), 'package.json')}.`);
  }

  return version;
}

async function readExpoDevDependency(): Promise<string> {
  const { devDependencies } = await readJson<{
    devDependencies?: Record<string, string>;
  }>(path.join(PACKAGE_ROOT, 'package.json'));
  const pinned = devDependencies?.['expo'];

  if (!pinned) {
    throw new Error(
      'create-gco-app must keep an `expo` devDependency matching catalog:mobile so this ' +
        'guard can read bundledNativeModules.json offline.',
    );
  }

  return pinned;
}

async function readBundledNativeModules(): Promise<Record<string, string>> {
  const manifest = await readJson<Record<string, string>>(
    path.join(resolveExpoDir(), 'bundledNativeModules.json'),
  );

  // A manifest that parsed but carries nothing would make every assertion below
  // vacuously true — the exact shape this whole gate exists to prevent.
  if (Object.keys(manifest).length === 0) {
    throw new Error(
      'expo/bundledNativeModules.json is empty. Expo moved or renamed it; re-derive this ' +
        'guard against the new source rather than hardcoding native versions.',
    );
  }

  return manifest;
}

describe('catalog:mobile natives — derived from the pinned Expo SDK', () => {
  it('installs the same expo the mobile template pins', async () => {
    const { catalogs } = await getDependencySources();
    const catalogPin = catalogs['mobile']?.['expo'];

    expect(
      catalogPin,
      'catalog:mobile must pin expo — it anchors the whole derivation',
    ).toBeDefined();

    // EXACT, not a range. A tilde lets the SDK float to a patch that blesses
    // different natives than the ones pinned beside it, which is the defect this
    // guard closes; it would also read one SDK's manifest while apps install
    // another's. It further blinds Renovate: an in-range value raises no update,
    // so `expo` never appeared in its own `expo-sdk` group.
    expect(catalogPin, 'catalog:mobile must pin expo exactly, never a range').toMatch(
      /^\d+\.\d+\.\d+$/,
    );

    expect(
      await readExpoDevDependency(),
      'the local expo devDependency must equal catalog:mobile — otherwise this guard reads ' +
        'the blessings of an SDK scaffolded apps do not install. On an SDK bump, move both.',
    ).toBe(catalogPin);

    // Declared == declared proves nothing: the manifest below is read from what
    // is INSTALLED. Without this, bumping the catalog AND the devDependency
    // together but not reinstalling leaves the guard reading the previous SDK's
    // blessings and green-lighting unchanged natives — a vacuous pass. CI is
    // immune (`pnpm install --frozen-lockfile`); a developer running tests over a
    // stale node_modules is not, and is exactly who this helps.
    expect(
      await readInstalledExpoVersion(),
      'the INSTALLED expo must equal catalog:mobile — node_modules is stale, so the ' +
        'assertion below would read the wrong SDK. Run `pnpm install`.',
    ).toBe(catalogPin);
  });

  it('states exactly what the pinned SDK blesses for every native it pins', async () => {
    const { catalogs } = await getDependencySources();
    const bundledNativeModules = await readBundledNativeModules();
    const mobileCatalog = catalogs['mobile'] ?? {};

    // The intersection must be non-empty, or "no mismatches" would mean "nothing
    // was compared" — a green gate over an empty set.
    const judged = Object.keys(mobileCatalog).filter((name) => name in bundledNativeModules);
    expect(
      judged.length,
      'no catalog:mobile key appears in bundledNativeModules.json — the guard compared nothing',
    ).toBeGreaterThan(0);

    const mismatches = findNativeSpecMismatches(mobileCatalog, bundledNativeModules);

    expect(
      mismatches,
      `catalog:mobile disagrees with expo@${await readInstalledExpoVersion()}'s ` +
        'bundledNativeModules.json:\n' +
        mismatches.map((m) => `  - ${m.name}: ${m.reason}`).join('\n') +
        '\nRun `pnpm exec expo install --fix` in a real scaffold and copy the resulting ' +
        'versions into catalog:mobile — keep Expo\'s spec SHAPE (exact stays exact, tilde ' +
        'stays tilde). Do not edit this test to make it pass.',
    ).toEqual([]);
  });
});

describe('findNativeSpecMismatches — classifier contract (synthetic)', () => {
  it('accepts a catalog that mirrors the blessed spec exactly', () => {
    expect(
      findNativeSpecMismatches(
        { 'react-native': '0.86.2', 'react-native-screens': '~4.26.0' },
        { 'react-native': '0.86.2', 'react-native-screens': '~4.26.0' },
      ),
    ).toEqual([]);
  });

  it('flags an exact pin below what the SDK blesses exactly', () => {
    const [mismatch, ...rest] = findNativeSpecMismatches(
      { 'react-native': '0.86.0' },
      { 'react-native': '0.86.2' },
    );
    expect(rest).toEqual([]);
    expect(mismatch).toMatchObject({ name: 'react-native', catalog: '0.86.0', blessed: '0.86.2' });
  });

  it('flags an exact pin outside a blessed series — the 57.0.8 screens move', () => {
    expect(
      findNativeSpecMismatches({ 'react-native-screens': '4.25.2' }, { 'react-native-screens': '~4.26.0' }),
    ).toHaveLength(1);
  });

  it('accepts an exact pin INSIDE a blessed series', () => {
    expect(
      findNativeSpecMismatches({ 'react-native-screens': '4.26.2' }, { 'react-native-screens': '~4.26.0' }),
    ).toEqual([]);
  });

  it('accepts a tilde floor below a blessed tilde in the same series', () => {
    // `expo-router: ~57.0.2` against a blessed `~57.0.9` resolves to a blessed
    // version, so it is not drift. Failing this would fail every expo-* entry on
    // every SDK patch.
    expect(
      findNativeSpecMismatches({ 'expo-router': '~57.0.2' }, { 'expo-router': '~57.0.9' }),
    ).toEqual([]);
  });

  it('flags a tilde in a DIFFERENT series from the blessed one', () => {
    // The ceiling moved: `~57.0.x` can never resolve into `~57.1.x`.
    expect(
      findNativeSpecMismatches({ 'expo-router': '~57.0.2' }, { 'expo-router': '~57.1.0' }),
    ).toHaveLength(1);
  });

  it('flags a caret, which admits versions the SDK does not bless', () => {
    expect(
      findNativeSpecMismatches({ 'react-native-screens': '^4.26.0' }, { 'react-native-screens': '~4.26.0' }),
    ).toHaveLength(1);
  });

  it('judges only keys the SDK blesses', () => {
    // `expo` itself, the Jest/ESLint tooling and babel-preset-expo are absent
    // from bundledNativeModules — expo-doctor does not police them.
    expect(
      findNativeSpecMismatches(
        { expo: '57.0.9', jest: '^29.7.0', 'babel-preset-expo': '~57.0.1' },
        { 'react-native': '0.86.2' },
      ),
    ).toEqual([]);
  });

  it('handles an empty / undefined catalog', () => {
    expect(findNativeSpecMismatches({}, { 'react-native': '0.86.2' })).toEqual([]);
    expect(findNativeSpecMismatches(undefined, { 'react-native': '0.86.2' })).toEqual([]);
  });
});
