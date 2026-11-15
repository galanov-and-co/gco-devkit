/**
 * gco-devkit#1135: the scaffold's `packageExtensions` gives @astrojs/astro2tsx
 * the @emnapi/runtime its manifest leaves out.
 *
 * Without it pnpm fills @napi-rs/wasm-runtime's required `@emnapi/runtime` peer
 * with the highest version in the graph, which was rolldown 1.3's
 * 2.0.0-beta.2. Runtime 2 against astro2tsx's core 1.11.3 throws on load,
 * astro check reads that as `@astrojs/check` missing and prompts, and
 * `lint:astro` hangs or crashes. These tests render the shipped workspace file
 * and hold the entry to the published manifests below.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { renderTemplate } from '../engine/template.js';
import { fixtureContext } from '../engine/template-fixture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_TEMPLATE = path.resolve(__dirname, '../../templates/root/pnpm-workspace.yaml.eta');

/** `dependencies` of each published @astrojs/astro2tsx with a binding (npm view, 2026-11-16). */
const ASTRO2TSX_DEPENDENCIES: Record<string, Record<string, string>> = {
  '0.0.1': {},
  '0.1.0': { '@emnapi/core': '1.11.3', '@napi-rs/wasm-runtime': '1.2.4' },
  '0.1.1': { '@emnapi/core': '1.11.3', '@napi-rs/wasm-runtime': '1.2.4' },
  '0.1.2': { '@emnapi/core': '1.11.3', '@napi-rs/wasm-runtime': '1.2.4' },
  '0.1.3': { '@emnapi/core': '1.11.3', '@napi-rs/wasm-runtime': '1.2.4' },
  '0.1.4': { '@emnapi/core': '1.11.3', '@emnapi/runtime': '1.11.3', '@napi-rs/wasm-runtime': '1.2.4' },
};

/** @napi-rs/wasm-runtime 1.2.4's `peerDependencies['@emnapi/runtime']`: admits the 2.0 pre-releases. */
const WASM_RUNTIME_RUNTIME_PEER = '^1.7.1 || ^2.0.0-alpha.4';

interface Extension {
  dependencies?: Record<string, string>;
}

async function renderedExtensions(): Promise<Record<string, Extension>> {
  const parsed = parseYaml(await renderTemplate(WORKSPACE_TEMPLATE, fixtureContext)) as {
    packageExtensions?: Record<string, Extension>;
  };
  return parsed.packageExtensions ?? {};
}

/** The @emnapi/runtime the rendered workspace gives astro2tsx `version`, own or extended. */
function runtimeFor(version: string, extensions: Record<string, Extension>): string | undefined {
  const own = ASTRO2TSX_DEPENDENCIES[version]?.['@emnapi/runtime'];
  if (own) return own;
  for (const [selector, extension] of Object.entries(extensions)) {
    const at = selector.lastIndexOf('@');
    if (selector.slice(0, at) !== '@astrojs/astro2tsx') continue;
    if (!semver.satisfies(version, selector.slice(at + 1))) continue;
    const runtime = extension.dependencies?.['@emnapi/runtime'];
    if (runtime) return runtime;
  }
  return undefined;
}

describe('scaffold packageExtensions (gco-devkit#1135)', () => {
  it('gives every published @astrojs/astro2tsx an @emnapi/runtime equal to its @emnapi/core', async () => {
    const extensions = await renderedExtensions();
    const misses: string[] = [];
    for (const [version, deps] of Object.entries(ASTRO2TSX_DEPENDENCIES)) {
      const runtime = runtimeFor(version, extensions);
      if (runtime !== deps['@emnapi/core']) {
        misses.push(`astro2tsx@${version}: runtime ${runtime ?? 'left to peer resolution'}, core ${deps['@emnapi/core']}`);
      }
    }
    expect(misses).toEqual([]);
  });

  it('declares a stable runtime the wasm-runtime peer admits', async () => {
    const extensions = await renderedExtensions();
    const runtimes = Object.entries(extensions)
      .filter(([selector]) => selector.startsWith('@astrojs/astro2tsx@'))
      .map(([, extension]) => extension.dependencies?.['@emnapi/runtime']);
    expect(runtimes.length).toBeGreaterThan(0);
    for (const runtime of runtimes) {
      expect(semver.valid(runtime ?? ''), `${runtime} is not an exact version`).not.toBeNull();
      expect(semver.prerelease(runtime ?? '')).toBeNull();
      expect(semver.satisfies(runtime ?? '', WASM_RUNTIME_RUNTIME_PEER)).toBe(true);
    }
  });

  it('extends only the releases that leave the runtime out', async () => {
    const extensions = await renderedExtensions();
    const selected = Object.keys(ASTRO2TSX_DEPENDENCIES).filter((version) =>
      Object.keys(extensions).some((selector) => {
        const at = selector.lastIndexOf('@');
        return selector.slice(0, at) === '@astrojs/astro2tsx' && semver.satisfies(version, selector.slice(at + 1));
      }),
    );
    expect(selected).toEqual(['0.1.0', '0.1.1', '0.1.2', '0.1.3']);
  });
});
