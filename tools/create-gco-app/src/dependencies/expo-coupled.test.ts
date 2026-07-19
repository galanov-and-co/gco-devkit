import { describe, expect, it } from 'vitest';
import { deriveExpoCoupledPackages } from './expo-coupled.js';
import { getDependencySources } from './sources.js';

/**
 * The maturity-gate exemption is only correct if it exempts EXACTLY the
 * Expo-coupled packages: too few → expo-doctor goes red under the 7-day gate;
 * too many → a community / app-added or default-catalog package silently loses
 * the supply-chain buffer. These tests pin that partition against the live
 * source catalog and lock the classifier's contract so it can't regress.
 */

// MUST STAY GATED — absent from bundledNativeModules and never checked by
// expo-doctor, so they keep the 7-day buffer (core/rules/mobile/security.md §5).
const GATED = [
  'eslint',
  'jest',
  '@types/jest',
  '@types/react',
  '@testing-library/react-native',
  'react-test-renderer',
];

describe('deriveExpoCoupledPackages — over the live source catalog', () => {
  it('exempts every Expo-coupled catalog:mobile key and NO gated key', async () => {
    const { expoCoupledPackages } = await getDependencySources();

    // ⊇ the Expo-coupled set — including the tricky members: `@sentry/react-native`
    // (in bundledNativeModules but not name-classifiable), `@expo/html-elements`
    // and `babel-preset-expo` / `jest-expo` (Expo-namespaced but NOT in
    // bundledNativeModules), and the React core the SDK locks.
    for (const name of [
      'expo',
      'expo-router',
      'expo-updates',
      '@expo/html-elements',
      'babel-preset-expo',
      'eslint-config-expo',
      'jest-expo',
      'react',
      'react-dom',
      'react-native',
      'react-native-svg',
      'react-native-reanimated',
      'react-native-web',
      '@sentry/react-native',
    ]) {
      expect(expoCoupledPackages, `should exempt ${name}`).toContain(name);
    }

    // ⊉ every gated tooling/test package.
    for (const name of GATED) {
      expect(expoCoupledPackages, `must NOT exempt ${name}`).not.toContain(name);
    }
  });

  it('classifies every catalog:mobile key as either coupled or gated (loud on drift)', async () => {
    const { catalogs, expoCoupledPackages } = await getDependencySources();
    const mobileKeys = Object.keys(catalogs['mobile'] ?? {}).sort();
    const gated = mobileKeys.filter((k) => !expoCoupledPackages.includes(k));

    // Partition is total: coupled ∪ gated == all keys. A new catalog:mobile key
    // a future SDK bump adds lands in exactly one bucket — no key goes
    // unaccounted, and the assertion above forces a conscious classification.
    expect([...expoCoupledPackages, ...gated].sort()).toEqual(mobileKeys);
    // The gated remainder is EXACTLY the documented tooling set.
    expect(gated.sort()).toEqual([...GATED].sort());
  });

  it('emits EXACT names only — never a wildcard (containment)', async () => {
    const { expoCoupledPackages } = await getDependencySources();
    expect(expoCoupledPackages.filter((n) => n.includes('*'))).toEqual([]);
  });

  it('returns a sorted list (deterministic emitted output)', async () => {
    const { expoCoupledPackages } = await getDependencySources();
    expect(expoCoupledPackages).toEqual([...expoCoupledPackages].sort());
  });
});

describe('deriveExpoCoupledPackages — classifier contract (synthetic)', () => {
  it('couples Expo-published packages by namespace, not by an app allow-list', () => {
    const coupled = deriveExpoCoupledPackages({
      expo: '~57.0.4',
      'expo-future-module': '~57.0.0', // a not-yet-existing expo-* dep
      '@expo/anything': '1.0.0',
      'some-tooling-expo': '1.0.0', // *-expo suffix (e.g. babel-preset-expo)
    });
    expect(coupled).toEqual([
      '@expo/anything',
      'expo',
      'expo-future-module',
      'some-tooling-expo',
    ]);
  });

  it('couples the React-Native family + non-namespaced natives', () => {
    const coupled = deriveExpoCoupledPackages({
      'react-native': '0.86.0',
      'react-native-edge-to-edge': '1.0.0', // a hypothetical future native
      react: '19.2.3',
      'react-dom': '19.2.3',
      '@sentry/react-native': '~7.11.0',
    });
    expect(coupled).toEqual([
      '@sentry/react-native',
      'react',
      'react-dom',
      'react-native',
      'react-native-edge-to-edge',
    ]);
  });

  it('keeps gated tooling/test packages OUT even though they sit in catalog:mobile', () => {
    const coupled = deriveExpoCoupledPackages(
      Object.fromEntries(GATED.map((n) => [n, '1.0.0'])),
    );
    expect(coupled).toEqual([]);
  });

  it('does not couple a scoped test lib that merely ends in react-native', () => {
    // Guards the react-native-* prefix against over-matching a scoped name.
    const coupled = deriveExpoCoupledPackages({
      '@testing-library/react-native': '^13.3.3',
    });
    expect(coupled).toEqual([]);
  });

  it('does not couple arbitrary community/app-added dependencies', () => {
    const coupled = deriveExpoCoupledPackages({
      lodash: '^4.0.0',
      zustand: '^5.0.0',
      'date-fns': '^3.0.0',
    });
    expect(coupled).toEqual([]);
  });

  it('handles an empty / undefined catalog', () => {
    expect(deriveExpoCoupledPackages({})).toEqual([]);
    expect(deriveExpoCoupledPackages(undefined)).toEqual([]);
  });
});
