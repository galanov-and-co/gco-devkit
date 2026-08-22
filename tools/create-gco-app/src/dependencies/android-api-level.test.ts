import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as yaml from 'yaml';
import { getDependencySources } from './sources.js';

/**
 * The Android E2E emulator must run the API level the app actually targets.
 * Android gates its behavior changes on `targetSdk >= X AND device OS >= X`, so an
 * emulator below the app's targetSdk cannot execute them at all — the suite goes
 * green while never exercising edge-to-edge enforcement or window-inset handling.
 * That is how the default sat at API 34 through an SDK bump to targetSdk 36.
 *
 * A comment saying "keep these in sync" is the same hand-sync that produced the
 * stale value, so this derives the expected level instead of restating it:
 *
 *   catalog:mobile pins `react-native` EXACTLY
 *     → that package ships gradle/libs.versions.toml
 *       → whose `targetSdk` key is what Expo's root Gradle plugin applies
 *         → which is what the emulator must match.
 *
 * No Expo-major → API mapping table appears anywhere here on purpose: such a table
 * is itself a hand-maintained constant and would just relocate the staleness. The
 * chain tracks automatically because the RN pin moves with the SDK bump.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, '../..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const WORKFLOW_PATH = path.join(
  REPO_ROOT,
  '.github/workflows/gco-mobile-e2e-android.yml',
);

/**
 * Locate the INSTALLED react-native. Resolved by path rather than
 * `require.resolve` because the Gradle catalog sits outside the package's
 * `exports` map. Missing means the devDependency is gone — fail loudly; a guard
 * that silently skips is worse than no guard.
 */
function resolveReactNativeDir(): string {
  const candidates = [
    path.join(PACKAGE_ROOT, 'node_modules/react-native'),
    path.join(REPO_ROOT, 'node_modules/react-native'),
  ];

  const found = candidates.find((candidate) =>
    existsSync(path.join(candidate, 'gradle/libs.versions.toml')),
  );
  if (!found) {
    throw new Error(
      'Unable to locate react-native/gradle/libs.versions.toml. The `react-native` ' +
        'devDependency of create-gco-app exists ONLY so this guard can read the ' +
        'authoritative targetSdk offline — reinstall it rather than deleting this test. ' +
        `Checked: ${candidates.join(', ')}`,
    );
  }

  return found;
}

async function readInstalledReactNativeVersion(): Promise<string> {
  const content = await readFile(
    path.join(resolveReactNativeDir(), 'package.json'),
    'utf-8',
  );
  const { version } = JSON.parse(content) as { version?: string };

  if (!version) {
    throw new Error(
      `No \`version\` in ${path.join(resolveReactNativeDir(), 'package.json')}.`,
    );
  }

  return version;
}

async function readPinnedTargetSdk(): Promise<string> {
  const catalogPath = path.join(resolveReactNativeDir(), 'gradle/libs.versions.toml');
  const content = await readFile(catalogPath, 'utf-8');
  const targetSdk = /^\s*targetSdk\s*=\s*"([^"]+)"/m.exec(content)?.[1];

  if (!targetSdk) {
    throw new Error(
      `No \`targetSdk\` key in ${catalogPath}. React Native moved or renamed it; ` +
        're-derive this guard against the new source rather than hardcoding a level.',
    );
  }

  return targetSdk;
}

async function readWorkflowApiLevelDefault(): Promise<string> {
  const parsed = yaml.parse(await readFile(WORKFLOW_PATH, 'utf-8')) as Record<
    string,
    unknown
  >;

  // `on:` is a YAML 1.1 boolean but a YAML 1.2 string; accept whichever the
  // parser produced so this cannot silently read `undefined` and vacuously pass.
  const triggers = (parsed['on'] ?? parsed[String(true)]) as
    | { workflow_call?: { inputs?: Record<string, { default?: unknown }> } }
    | undefined;
  const apiLevel = triggers?.workflow_call?.inputs?.['api-level']?.default;

  if (typeof apiLevel !== 'string') {
    throw new Error(
      `Could not read the api-level input default from ${WORKFLOW_PATH} (got ${String(apiLevel)}).`,
    );
  }

  return apiLevel;
}

async function readReactNativeDevDependency(): Promise<string> {
  const content = await readFile(path.join(PACKAGE_ROOT, 'package.json'), 'utf-8');
  const { devDependencies } = JSON.parse(content) as {
    devDependencies?: Record<string, string>;
  };
  const pinned = devDependencies?.['react-native'];

  if (!pinned) {
    throw new Error(
      'create-gco-app must keep a `react-native` devDependency matching catalog:mobile ' +
        'so this guard can read the authoritative targetSdk offline.',
    );
  }

  return pinned;
}

describe('Android E2E emulator api-level — derived from the pinned React Native', () => {
  it('installs the same react-native the mobile template pins', async () => {
    const { catalogs } = await getDependencySources();
    // `catalogs.expo`, not `catalogs.mobile` — the named catalog was split by who
    // owns the version, and `react-native` is blessed by the pinned SDK. The old
    // name still resolves to a real catalog, so reading it here would give
    // `undefined` and this guard would fail for the wrong reason.
    const catalogPin = catalogs['expo']?.['react-native'];

    expect(
      catalogPin,
      'catalog:expo must pin react-native — it anchors the whole derivation',
    ).toBeDefined();

    // Exact (not a range) so `targetSdk` read locally is the one scaffolded apps build
    // against. catalog:expo pins the natives exactly by policy; if that ever changes,
    // this guard's premise breaks and it must be re-derived, not relaxed.
    expect(catalogPin, 'catalog:expo must pin react-native exactly').toMatch(
      /^\d+\.\d+\.\d+$/,
    );

    expect(
      await readReactNativeDevDependency(),
      'the local react-native devDependency must equal catalog:expo — otherwise this ' +
        'guard reads the targetSdk of a version scaffolded apps do not use. On an SDK ' +
        'bump, move both.',
    ).toBe(catalogPin);

    // Declared == declared proves nothing on its own: the targetSdk below is read
    // from what is INSTALLED. Without this, bumping the catalog AND the
    // devDependency together but not reinstalling leaves the guard reading the
    // previous version's targetSdk, green-lighting an unchanged api-level — a
    // vacuous pass. CI is immune (`pnpm install --frozen-lockfile`); a developer
    // running tests over a stale node_modules is not, and is exactly who this helps.
    expect(
      await readInstalledReactNativeVersion(),
      'the INSTALLED react-native must equal catalog:expo — node_modules is stale, so ' +
        'the targetSdk assertion below would read the wrong version. Run `pnpm install`.',
    ).toBe(catalogPin);
  });

  it('runs the emulator at the targetSdk the pinned React Native declares', async () => {
    const targetSdk = await readPinnedTargetSdk();

    expect(
      await readWorkflowApiLevelDefault(),
      `gco-mobile-e2e-android.yml's api-level default must equal the pinned React ` +
        `Native's targetSdk (${targetSdk}). A lower emulator cannot execute the Android ` +
        `behavior changes the app has opted into, so the suite would pass while covering ` +
        `nothing. Raise the default to '${targetSdk}'.`,
    ).toBe(targetSdk);
  });
});
