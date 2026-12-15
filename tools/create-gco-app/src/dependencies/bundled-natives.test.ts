import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findNativeSpecMismatches } from './bundled-natives.js';
import { getDependencySources } from './sources.js';

/**
 * `catalog:expo` must state, for every native it pins, exactly what the pinned
 * Expo SDK blesses. expo-doctor is the downstream check and it runs in a real
 * scaffold — minutes of install, and only after a release. This is the same
 * assertion in milliseconds, offline, over the source of truth.
 *
 * The derivation chain, with no hand-written version anywhere in it:
 *
 *   catalog:expo pins `expo` EXACTLY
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
      'create-gco-app must keep an `expo` devDependency matching catalog:expo so this ' +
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

describe('catalog:expo natives — derived from the pinned Expo SDK', () => {
  it('installs the same expo the mobile template pins', async () => {
    const { catalogs } = await getDependencySources();
    // `catalogs.expo`, not `catalogs.mobile`. The named catalog was split by who
    // OWNS the version: `catalog:expo` is the set the pinned SDK decides, which
    // is exactly the set this guard grades. `catalog:mobile` still exists and
    // still has entries, so reading the old name here would resolve to a real
    // catalog with none of the natives in it and this suite would go vacuous
    // rather than red.
    const catalogPin = catalogs['expo']?.['expo'];

    expect(
      catalogPin,
      'catalog:expo must pin expo — it anchors the whole derivation',
    ).toBeDefined();

    // EXACT, not a range. A tilde lets the SDK float to a patch that blesses
    // different natives than the ones pinned beside it, which is the defect this
    // guard closes; it would also read one SDK's manifest while apps install
    // another's. It further blinds Renovate: an in-range value raises no update,
    // so `expo` never appeared in its own `expo-sdk` group.
    expect(catalogPin, 'catalog:expo must pin expo exactly, never a range').toMatch(
      /^\d+\.\d+\.\d+$/,
    );

    expect(
      await readExpoDevDependency(),
      'the local expo devDependency must equal catalog:expo — otherwise this guard reads ' +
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
      'the INSTALLED expo must equal catalog:expo — node_modules is stale, so the ' +
        'assertion below would read the wrong SDK. Run `pnpm install`.',
    ).toBe(catalogPin);
  });

  it('states exactly what the pinned SDK blesses for every native it pins', async () => {
    const { catalogs } = await getDependencySources();
    const bundledNativeModules = await readBundledNativeModules();
    const expoCatalog = catalogs['expo'] ?? {};

    // "No mismatches" must not be able to mean "nothing was compared". A count
    // threshold cannot tell 20 judged from 1, so name the packages that MUST be
    // in scope: these four are the ones that actually broke (57.0.8 moved
    // screens; 57.0.9 moved the other three). If one of them stops being a
    // `catalog:expo` key — moved to a literal version in the mobile template,
    // say — it silently stops being judged, and only naming it here notices.
    const judged = Object.keys(expoCatalog).filter((name) => name in bundledNativeModules);
    for (const core of [
      'react-native',
      'react-native-reanimated',
      'react-native-screens',
      'react-native-worklets',
    ]) {
      expect(
        judged,
        `${core} must be judged against the SDK — it is Expo-blessed and it is one of the four that broke`,
      ).toContain(core);
    }

    const mismatches = findNativeSpecMismatches(expoCatalog, bundledNativeModules);

    expect(
      mismatches,
      `catalog:expo disagrees with expo@${await readInstalledExpoVersion()}'s ` +
        'bundledNativeModules.json:\n' +
        mismatches.map((m) => `  - ${m.name}: ${m.reason}`).join('\n') +
        '\nRun `pnpm exec expo install --fix` in a real scaffold and copy the resulting ' +
        "versions into catalog:expo — keep Expo's spec SHAPE (exact stays exact, tilde " +
        'stays tilde). Do not edit this test to make it pass.',
    ).toEqual([]);
  });

  it('keeps Renovate off every entry the SDK decides, and on the rest', async () => {
    // Renovate reads only the registry, so it proposes a blessed native past what the SDK lists and turns the
    // expo-sdk PR red above. renovate.json freezes exactly these entries, plus the two a frozen package pins exactly
    // (rule R4): `@sentry/cli` by `@sentry/react-native`, `test-renderer` by `jest-expo`; a package the SDK
    // starts or stops listing goes red here on its bump.
    const { catalogs } = await getDependencySources();
    const bundledNativeModules = await readBundledNativeModules();
    const decided = Object.keys(catalogs['expo'] ?? {}).filter(
      (name) => name in bundledNativeModules,
    );
    const { packageRules } = await readJson<{
      packageRules: {
        matchDepTypes?: string[];
        matchPackageNames?: string[];
        enabled?: boolean;
      }[];
    }>(path.join(REPO_ROOT, 'renovate.json'));
    const frozen = packageRules.filter(
      (rule) => rule.enabled === false && rule.matchDepTypes?.includes('pnpm.catalog.expo'),
    );
    expect(frozen).toHaveLength(1);
    expect([...(frozen[0]?.matchPackageNames ?? [])].sort()).toEqual(
      [...decided, '@sentry/cli', 'test-renderer'].sort(),
    );
  });
});

/**
 * Synthetic fixtures use OBVIOUSLY FAKE package names and versions (`1.2.3`,
 * `~1.2.0`) on purpose. Real ones read as a mirror of the live catalog, and the
 * first maintainer to bump the SDK would "fix" them to match — turning a fixed
 * classifier contract into a second, drifting copy of the manifest. What these
 * pin is the SHAPE relationship, which no SDK bump changes. Real versions are
 * judged against the real manifest in the suite above; that is where they
 * belong.
 */
describe('findNativeSpecMismatches — classifier contract (synthetic)', () => {
  it('accepts a catalog that mirrors the blessed spec exactly', () => {
    expect(
      findNativeSpecMismatches(
        { 'native-exact': '1.2.3', 'native-ranged': '~4.5.0' },
        { 'native-exact': '1.2.3', 'native-ranged': '~4.5.0' },
      ),
    ).toEqual([]);
  });

  it('flags an exact pin below what the SDK blesses exactly', () => {
    const [mismatch, ...rest] = findNativeSpecMismatches(
      { 'native-exact': '1.2.1' },
      { 'native-exact': '1.2.3' },
    );
    expect(rest).toEqual([]);
    expect(mismatch).toMatchObject({ name: 'native-exact', catalog: '1.2.1', blessed: '1.2.3' });
  });

  it('flags an exact pin whose MINOR is outside a blessed series', () => {
    // The `react-native-screens` shape at SDK 57.0.8: 4.25.2 against ~4.26.0.
    expect(
      findNativeSpecMismatches({ 'native-ranged': '1.1.9' }, { 'native-ranged': '~1.2.0' }),
    ).toHaveLength(1);
  });

  it('flags an exact pin below the blessed FLOOR inside the same series', () => {
    // The case this guard first missed, and the one a major.minor check cannot
    // see. An exact pin resolves to precisely itself, so 1.2.0 installs forever
    // while the SDK blesses >= 1.2.8. Measured live as `expo-constants: 57.0.2`
    // against a blessed `~57.0.8`: expo-doctor 18/20, exit 1, while this suite
    // was green.
    const [mismatch, ...rest] = findNativeSpecMismatches(
      { 'native-ranged': '1.2.0' },
      { 'native-ranged': '~1.2.8' },
    );
    expect(rest).toEqual([]);
    expect(mismatch).toMatchObject({ name: 'native-ranged', catalog: '1.2.0', blessed: '~1.2.8' });
  });

  // A string compare gets the 9-vs-10 pair wrong in BOTH directions, and only
  // one of them is noisy. These are two separate tests on purpose: in one test
  // the loud assertion runs first and short-circuits, so the quiet one could
  // never be the assertion that reports — and the quiet one is the dangerous
  // one. Of an asymmetric pair, the silent branch earns its own test.

  it('compares the floor numerically — a valid high patch is not flagged', () => {
    // Loud direction: '1.2.10' < '1.2.9' as strings, so a string compare FLAGS
    // a valid pin. Wrong, but wrong in the direction someone investigates.
    expect(
      findNativeSpecMismatches({ 'native-ranged': '1.2.10' }, { 'native-ranged': '~1.2.9' }),
      '1.2.10 is above the ~1.2.9 floor and must be accepted',
    ).toEqual([]);
  });

  it('compares the floor numerically — a below-floor patch is still flagged', () => {
    // Silent direction: '1.2.9' >= '1.2.10' as strings, so a string compare
    // ACCEPTS a pin below the blessed floor — reopening M1 exactly, with
    // nothing to notice. This is the assertion that inverts if the comparison
    // ever loses its Number() coercion.
    expect(
      findNativeSpecMismatches({ 'native-ranged': '1.2.9' }, { 'native-ranged': '~1.2.10' }),
      '1.2.9 is BELOW the ~1.2.10 floor and must be flagged',
    ).toHaveLength(1);
  });

  it('accepts an exact pin AT or ABOVE the blessed floor', () => {
    for (const pin of ['1.2.0', '1.2.4']) {
      expect(
        findNativeSpecMismatches({ 'native-ranged': pin }, { 'native-ranged': '~1.2.0' }),
        `${pin} is inside the blessed ~1.2.0 series`,
      ).toEqual([]);
    }
  });

  it('accepts a tilde floor below a blessed tilde in the same series', () => {
    // A RANGE can move, an exact pin cannot — which is why the floor is
    // deliberately NOT compared here. `~1.2.0` against a blessed `~1.2.8`
    // resolves to the newest published, which is blessed. Failing this would
    // fail every expo-* entry on every SDK patch, for no defect.
    expect(
      findNativeSpecMismatches({ 'native-ranged': '~1.2.0' }, { 'native-ranged': '~1.2.8' }),
    ).toEqual([]);
  });

  it('flags a tilde in a DIFFERENT series from the blessed one', () => {
    // The ceiling moved: `~1.2.x` can never resolve into `~1.3.x`.
    expect(
      findNativeSpecMismatches({ 'native-ranged': '~1.2.0' }, { 'native-ranged': '~1.3.0' }),
    ).toHaveLength(1);
  });

  it('flags a caret, which admits versions the SDK does not bless', () => {
    expect(
      findNativeSpecMismatches({ 'native-ranged': '^1.2.0' }, { 'native-ranged': '~1.2.0' }),
    ).toHaveLength(1);
  });

  it('judges only keys the SDK blesses', () => {
    // `expo` itself, the Jest/ESLint tooling and babel-preset-expo are absent
    // from bundledNativeModules — expo-doctor does not police them.
    expect(
      findNativeSpecMismatches(
        { 'not-a-native': '9.9.9', 'also-not-a-native': '^0.0.1' },
        { 'native-exact': '1.2.3' },
      ),
    ).toEqual([]);
  });

  it('handles an empty / undefined catalog', () => {
    expect(findNativeSpecMismatches({}, { 'native-exact': '1.2.3' })).toEqual([]);
    expect(findNativeSpecMismatches(undefined, { 'native-exact': '1.2.3' })).toEqual([]);
  });
});
