import { describe, expect, it } from 'vitest';
import { GATED_TOOLING, deriveExpoCoupledExemptions } from './expo-coupled.js';
import { getDependencySources } from './sources.js';

/**
 * The maturity-gate exemption is only correct if it exempts EXACTLY the right
 * set: too few → `pnpm install` fails / expo-doctor goes red under the 7-day
 * gate; too many → a community / app-added or default-catalog package silently
 * loses the supply-chain buffer. It has two parts: fixed publisher-namespace
 * globs (`@expo/*`, `@react-native/*`, `expo`, `expo-*`) that cover `expo` and
 * the transitive closure of the exempted packages, and EXACT catalog:mobile names
 * for the coupled packages outside those namespaces (the community-open
 * `react-native-*` prefix is NEVER globbed). These tests pin that contract so it
 * can't regress — CONTAINMENT below carries the scope-vs-prefix reasoning.
 */

// The fixed first-party publisher-namespace globs (cover expo + react-native +
// their transitive closures).
const EXPO_GLOBS = ['@expo/*', '@react-native/*', 'expo', 'expo-*'];

// MUST STAY GATED — absent from bundledNativeModules and never checked by
// expo-doctor, so they keep the 7-day buffer (portfolio/rules/mobile/security.md §5).
// IMPORTED, never re-listed: a copy here would leave every assertion below green
// when the real set in `expo-coupled.ts` is the only thing edited.

// The first-party glob is emitted alongside the derived list rather than by it
// (`minimumReleaseAgeExclude: ['@galanov-and-co/*', ...exemptions]`, pinned in
// `mobile.integration.test.ts`), so glob coverage has to be judged over both.
const FIRST_PARTY_GLOB = '@galanov-and-co/*';

/** pnpm matches `minimumReleaseAgeExclude` entries per name; `*` spans any run. */
function matchesGlob(name: string, glob: string): boolean {
  const pattern = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${pattern}$`).test(name);
}

// Expo-coupled BUT also present in the default catalog, so they are NOT exempt
// (pnpm's minimumReleaseAgeExclude is global by name — exempting them would strip
// the buffer from the default catalog's copy). Exact-pinned, so this is a no-op.
const SHARED_WITH_DEFAULT = ['react', 'react-dom'];

describe('deriveExpoCoupledExemptions — over the live source catalogs', () => {
  it('emits the Expo publisher globs (covering expo + its transitive closure)', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    for (const glob of EXPO_GLOBS) {
      expect(expoCoupledExemptions, `should exempt namespace ${glob}`).toContain(glob);
    }
    // The expo-* satellites are covered by the glob, NOT listed individually —
    // and so is `@react-native/jest-preset`, the one `@react-native/*` package
    // that is a catalog:mobile key in its own right (jest-expo's required peer).
    // A literal entry would be a second, drifting source of truth.
    for (const covered of [
      'expo-router',
      'expo-updates',
      '@expo/html-elements',
      '@react-native/jest-preset',
    ]) {
      expect(
        expoCoupledExemptions,
        `${covered} is covered by a glob and must not be listed literally`,
      ).not.toContain(covered);
    }
  });

  it('emits EXACT names for the coupled packages outside Expo namespaces', async () => {
    const { catalogs, expoCoupledExemptions } = await getDependencySources();
    for (const name of [
      '@sentry/react-native',
      'babel-preset-expo',
      'eslint-config-expo',
      'jest-expo',
      'react-native',
      'react-native-reanimated',
      'react-native-svg',
      'react-native-web',
      'react-native-worklets',
    ]) {
      expect(expoCoupledExemptions, `should exempt ${name}`).toContain(name);
      expect({ ...catalogs['expo'], ...catalogs['mobile'] }, `${name} must be a key of one of the mobile catalogs`).toHaveProperty(name);
    }
  });

  it('CONTAINMENT — every wildcard is a locked publisher namespace; no react-native-* glob', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    const wildcards = expoCoupledExemptions.filter((n) => n.includes('*')).sort();
    // The exhaustive set. Keep this an EXACT comparison: a `toContain` list
    // would be satisfied by any future glob someone bolts on, which is the one
    // thing containment has to prevent.
    // (`@galanov-and-co/*` is a separate template literal, not part of this list.)
    expect(wildcards).toEqual(['@expo/*', '@react-native/*', 'expo-*']);

    // WHY each of those three is admissible, and why `react-native-*` is not —
    // the distinction is SCOPE vs PREFIX, not a naming resemblance:
    //
    //   `@expo/*`, `@react-native/*`  npm ORG SCOPES. The registry enforces who
    //                                 may publish into them (`@react-native` is
    //                                 Meta-only: maintainers react-native-bot,
    //                                 fb). A glob CANNOT admit a third party.
    //   `expo-*`                      an unscoped PREFIX, globbed only because
    //                                 Expo is its sole real publisher.
    //   `react-native-*`              an unscoped PREFIX the community publishes
    //                                 into heavily — globbing it would exempt a
    //                                 community package an app adds later.
    //
    // `@react-native/` and `react-native-` are different objects. Reading the
    // first as though it inherited the second's danger is exactly why the
    // transitive `@react-native/*` closure stayed gated long enough to break
    // `pnpm install` in every fresh scaffold. Do NOT "simplify" this back.
    const scopes = wildcards.filter((n) => n.startsWith('@'));
    expect(scopes, 'every scoped wildcard must glob a whole locked org scope').toEqual(
      scopes.filter((n) => /^@[^/]+\/\*$/.test(n)),
    );
    // The community-open react-native PREFIX is NEVER emitted as a glob, in any
    // form — and no unscoped wildcard other than Expo's own prefix is either.
    expect(expoCoupledExemptions).not.toContain('react-native-*');
    expect(
      wildcards.filter((n) => !n.startsWith('@')),
      'the only unscoped prefix glob is Expo’s own',
    ).toEqual(['expo-*']);
  });

  it('does NOT exempt gated tooling or default-catalog-shared keys', async () => {
    const { catalog, expoCoupledExemptions } = await getDependencySources();
    for (const name of GATED_TOOLING) {
      expect(expoCoupledExemptions, `must NOT exempt ${name}`).not.toContain(name);
    }
    for (const name of SHARED_WITH_DEFAULT) {
      expect(catalog, `${name} must exist in the default catalog`).toHaveProperty(name);
      expect(expoCoupledExemptions, `${name} must NOT be exempt (shared)`).not.toContain(name);
    }
  });

  it('no gated-tooling name is swallowed by an emitted glob', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    const globs = [
      ...expoCoupledExemptions.filter((entry) => entry.includes('*')),
      FIRST_PARTY_GLOB,
    ];
    // The `not.toContain` assertions above cannot see this: a glob-covered name
    // never appears literally in the list, so a glob that swallowed `eslint` or
    // `jest` would leave them green while the package lost its 7-day buffer —
    // pnpm matches these per name, so glob coverage IS exemption, and it
    // overrides GATED_TOOLING (`expo-coupled.ts` documents why that override is
    // acceptable for `@react-native/jest-preset`, the one package it reaches).
    for (const name of GATED_TOOLING) {
      const covering = globs.filter((glob) => matchesGlob(name, glob));
      expect(
        covering,
        `${name} must keep the maturity buffer, but it is exempted by ${covering.join(', ')}`,
      ).toEqual([]);
    }
  });

  it('every non-glob entry is a catalog:mobile key outside the Expo namespaces (loud on drift)', async () => {
    const { catalog, catalogs, expoCoupledExemptions } = await getDependencySources();
    const defaultKeys = new Set(Object.keys(catalog));
    const nonGlob = expoCoupledExemptions.filter((n) => !n.includes('*'));
    // The exact part == the coupled catalog:mobile keys that are neither in an
    // Expo publisher namespace (covered by a glob) nor shared with the default
    // catalog. A new coupled native the classifier misses would drop out here.
    for (const name of nonGlob) {
      expect({ ...catalogs['expo'], ...catalogs['mobile'] }, `${name} must be a key of one of the mobile catalogs`).toHaveProperty(name);
      expect(defaultKeys.has(name), `${name} is default-catalog shared — must not be exempt`).toBe(
        false,
      );
    }
    // `expo` is the one non-glob Expo-namespace member (the SDK package itself).
    expect(nonGlob).toContain('expo');
  });

  it('returns a sorted list (deterministic emitted output)', async () => {
    const { expoCoupledExemptions } = await getDependencySources();
    expect(expoCoupledExemptions).toEqual([...expoCoupledExemptions].sort());
  });
});

describe('deriveExpoCoupledExemptions — classifier contract (synthetic)', () => {
  it('covers Expo-published packages by publisher glob, not by exact enumeration', () => {
    const exempt = deriveExpoCoupledExemptions(
      {
        expo: '~57.0.4',
        'expo-future-module': '~57.0.0', // covered by expo-* glob, not listed
        '@expo/anything': '1.0.0', // covered by @expo/* glob, not listed
        'some-tooling-expo': '1.0.0', // *-expo suffix, NOT a publisher namespace → exact
      },
      {},
    );
    expect(exempt).toEqual([
      '@expo/*',
      '@react-native/*',
      'expo',
      'expo-*',
      'some-tooling-expo',
    ]);
  });

  it('covers the @react-native/* ORG SCOPE by glob, while react-native-* stays exact', () => {
    const exempt = deriveExpoCoupledExemptions(
      {
        expo: '~57.0.4',
        '@react-native/jest-preset': '~0.86.2', // locked org scope → glob, not listed
        '@react-native/some-future-member': '0.86.2', // same scope, same treatment
        'react-native': '0.86.0', // community-open PREFIX → exact
        'react-native-svg': '15.15.4', // ditto — never globbed
      },
      {},
    );
    // The scope members are absent as literals: the `@react-native/*` glob is
    // what covers them, and it also reaches the transitive members that are
    // never catalog keys at all (`@react-native/babel-plugin-codegen` via
    // babel-preset-expo, `@react-native/codegen` via react-native, …) — which
    // is the whole reason it must be a glob and not an enumeration.
    expect(exempt).toEqual([
      '@expo/*',
      '@react-native/*',
      'expo',
      'expo-*',
      'react-native',
      'react-native-svg',
    ]);
  });

  it('emits the React-Native family + non-namespaced natives as EXACT names, never a glob', () => {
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
    // No Expo publisher package present → no Expo globs, and crucially NO
    // react-native-* glob (community-open prefix stays exact).
    expect(exempt).toEqual([
      '@sentry/react-native',
      'react',
      'react-dom',
      'react-native',
      'react-native-edge-to-edge',
    ]);
    expect(exempt.filter((n) => n.includes('*'))).toEqual([]);
  });

  it('drops keys shared with the default catalog (containment)', () => {
    // react/react-dom are Expo-coupled, but when they also live in the default
    // catalog the exemption drops them so the default catalog keeps its buffer.
    const exempt = deriveExpoCoupledExemptions(
      { react: '19.2.3', 'react-dom': '19.2.3', expo: '~57.0.4', 'react-native': '0.86.0' },
      { react: '^19.2.5', 'react-dom': '^19.2.5' },
    );
    expect(exempt).toEqual(['@expo/*', '@react-native/*', 'expo', 'expo-*', 'react-native']);
  });

  it('keeps gated tooling/test packages OUT even though they sit in catalog:mobile', () => {
    const exempt = deriveExpoCoupledExemptions(
      Object.fromEntries([...GATED_TOOLING].map((n) => [n, '1.0.0'])),
      {},
    );
    expect(exempt).toEqual([]);
  });

  it('does not couple a scoped test lib that merely ends in react-native', () => {
    const exempt = deriveExpoCoupledExemptions({ '@testing-library/react-native': '^13.3.3' }, {});
    expect(exempt).toEqual([]);
  });

  it('does not couple arbitrary non-Expo/non-RN dependencies', () => {
    const exempt = deriveExpoCoupledExemptions(
      { lodash: '^4.0.0', zustand: '^5.0.0', 'date-fns': '^3.0.0' },
      {},
    );
    expect(exempt).toEqual([]);
  });

  // NOTE on containment: the classifier is only sound over the CLOSED catalog:mobile
  // key set — given a `react-native-<x>` catalog key it would classify it coupled
  // (that is the internal filter). Containment holds at the EMITTED level: the real
  // catalog:mobile never contains community packages, and no `react-native-*` glob
  // is ever emitted, so a community `react-native-<x>` an APP adds is not exempt
  // (asserted over the live catalog above; proven live by the real-gate validation).

  it('handles an empty / undefined catalog', () => {
    expect(deriveExpoCoupledExemptions({}, {})).toEqual([]);
    expect(deriveExpoCoupledExemptions(undefined, undefined)).toEqual([]);
  });
});
