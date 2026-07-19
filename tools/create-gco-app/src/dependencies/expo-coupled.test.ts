import { describe, expect, it } from 'vitest';
import { deriveExpoCoupledExemptions } from './expo-coupled.js';
import { getDependencySources } from './sources.js';

/**
 * The maturity-gate exemption is only correct if it exempts EXACTLY the right
 * packages: too few → expo-doctor goes red under the 7-day gate; too many → a
 * community / app-added or default-catalog package silently loses the
 * supply-chain buffer. These tests pin that set against the live source catalogs
 * and lock the classifier + containment contract so it can't regress.
 */

// MUST STAY GATED — absent from bundledNativeModules and never checked by
// expo-doctor, so they keep the 7-day buffer (core/rules/mobile/security.md §5).
const GATED_TOOLING = [
  'eslint',
  'jest',
  '@types/jest',
  '@types/react',
  '@testing-library/react-native',
  'react-test-renderer',
];

// Expo-coupled BUT also present in the default catalog, so they are NOT exempt
// (pnpm's minimumReleaseAgeExclude is global by name — exempting them would strip
// the buffer from the default catalog's copy). Exact-pinned, so this is a no-op.
const SHARED_WITH_DEFAULT = ['react', 'react-dom'];

describe('deriveExpoCoupledExemptions — over the live source catalogs', () => {
  it('exempts every mobile-exclusive Expo-coupled key and NO gated key', async () => {
    const { catalogs, catalog, expoCoupledExemptions } = await getDependencySources();

    // ⊇ the exempt set — including the tricky members: `@sentry/react-native`
    // (in bundledNativeModules but not name-classifiable), `@expo/html-elements`
    // and `babel-preset-expo` / `jest-expo` (Expo-namespaced but NOT in
    // bundledNativeModules).
    for (const name of [
      'expo',
      'expo-router',
      'expo-updates',
      '@expo/html-elements',
      'babel-preset-expo',
      'eslint-config-expo',
      'jest-expo',
      'react-native',
      'react-native-svg',
      'react-native-reanimated',
      'react-native-web',
      '@sentry/react-native',
    ]) {
      expect(expoCoupledExemptions, `should exempt ${name}`).toContain(name);
      // Sanity: every asserted exemption really is a catalog:mobile key.
      expect(catalogs['mobile']).toHaveProperty(name);
    }

    // ⊉ every gated tooling/test package.
    for (const name of GATED_TOOLING) {
      expect(expoCoupledExemptions, `must NOT exempt ${name}`).not.toContain(name);
    }

    // ⊉ keys shared with the default catalog — containment (they stay gated in
    // the default catalog because pnpm's exclude is global by package name).
    for (const name of SHARED_WITH_DEFAULT) {
      expect(catalog, `${name} must exist in the default catalog`).toHaveProperty(name);
      expect(expoCoupledExemptions, `${name} must NOT be exempt (shared)`).not.toContain(name);
    }
  });

  it('every exemption is mobile-catalog-only (never a default-catalog key)', async () => {
    const { catalog, catalogs, expoCoupledExemptions } = await getDependencySources();
    const defaultKeys = new Set(Object.keys(catalog));
    for (const name of expoCoupledExemptions) {
      expect(catalogs['mobile'], `${name} must be a catalog:mobile key`).toHaveProperty(name);
      expect(defaultKeys.has(name), `${name} is in the default catalog — must not be exempt`).toBe(
        false,
      );
    }
  });

  it('classifies every catalog:mobile key (loud on drift)', async () => {
    const { catalogs, expoCoupledExemptions } = await getDependencySources();
    const mobileKeys = Object.keys(catalogs['mobile'] ?? {}).sort();
    const notExempt = mobileKeys.filter((k) => !expoCoupledExemptions.includes(k));

    // Partition is total: exempt ∪ not-exempt == all keys. A new catalog:mobile
    // key a future SDK bump adds lands in exactly one bucket.
    expect([...expoCoupledExemptions, ...notExempt].sort()).toEqual(mobileKeys);
    // The non-exempt remainder is EXACTLY the gated tooling + the shared React
    // core. If this fails with an unexpected extra, the culprit is a new coupled
    // native the name classifier missed — add it to NON_NAMESPACED_NATIVES
    // (bundledNativeModules is the arbiter), never to GATED_TOOLING.
    expect(notExempt.sort()).toEqual([...GATED_TOOLING, ...SHARED_WITH_DEFAULT].sort());
  });

  it('emits EXACT names only — never a wildcard (containment)', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    expect(expoCoupledExemptions.filter((n) => n.includes('*'))).toEqual([]);
  });

  it('returns a sorted list (deterministic emitted output)', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    expect(expoCoupledExemptions).toEqual([...expoCoupledExemptions].sort());
  });
});

describe('deriveExpoCoupledExemptions — classifier contract (synthetic)', () => {
  it('couples Expo-published packages by namespace, not by an app allow-list', () => {
    const exempt = deriveExpoCoupledExemptions(
      {
        expo: '~57.0.4',
        'expo-future-module': '~57.0.0', // a not-yet-existing expo-* dep
        '@expo/anything': '1.0.0',
        'some-tooling-expo': '1.0.0', // *-expo suffix (e.g. babel-preset-expo)
      },
      {},
    );
    expect(exempt).toEqual([
      '@expo/anything',
      'expo',
      'expo-future-module',
      'some-tooling-expo',
    ]);
  });

  it('couples the React-Native family + non-namespaced natives', () => {
    const exempt = deriveExpoCoupledExemptions(
      {
        'react-native': '0.86.0',
        'react-native-edge-to-edge': '1.0.0', // a hypothetical future native
        react: '19.2.3',
        'react-dom': '19.2.3',
        '@sentry/react-native': '~7.11.0',
      },
      {}, // empty default catalog → react/react-dom ARE exempt here
    );
    expect(exempt).toEqual([
      '@sentry/react-native',
      'react',
      'react-dom',
      'react-native',
      'react-native-edge-to-edge',
    ]);
  });

  it('drops keys shared with the default catalog (containment)', () => {
    // react/react-dom are Expo-coupled, but when they also live in the default
    // catalog the exemption drops them so the default catalog keeps its buffer.
    const exempt = deriveExpoCoupledExemptions(
      { react: '19.2.3', 'react-dom': '19.2.3', expo: '~57.0.4', 'react-native': '0.86.0' },
      { react: '^19.2.5', 'react-dom': '^19.2.5' },
    );
    expect(exempt).toEqual(['expo', 'react-native']);
  });

  it('keeps gated tooling/test packages OUT even though they sit in catalog:mobile', () => {
    const exempt = deriveExpoCoupledExemptions(
      Object.fromEntries(GATED_TOOLING.map((n) => [n, '1.0.0'])),
      {},
    );
    expect(exempt).toEqual([]);
  });

  it('does not couple a scoped test lib that merely ends in react-native', () => {
    // Guards the react-native-* prefix against over-matching a scoped name.
    const exempt = deriveExpoCoupledExemptions({ '@testing-library/react-native': '^13.3.3' }, {});
    expect(exempt).toEqual([]);
  });

  it('does not couple arbitrary community/app-added dependencies', () => {
    const exempt = deriveExpoCoupledExemptions(
      { lodash: '^4.0.0', zustand: '^5.0.0', 'date-fns': '^3.0.0' },
      {},
    );
    expect(exempt).toEqual([]);
  });

  it('handles an empty / undefined catalog', () => {
    expect(deriveExpoCoupledExemptions({}, {})).toEqual([]);
    expect(deriveExpoCoupledExemptions(undefined, undefined)).toEqual([]);
  });
});
