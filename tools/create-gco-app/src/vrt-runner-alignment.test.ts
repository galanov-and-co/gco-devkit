/**
 * VRT runner alignment guard.
 *
 * The runner's Playwright image, the scaffold's exact Playwright catalog pins,
 * its rendered VRT commands, and the released runner major are separate files.
 * Reading all four prevents a one-sided update from producing snapshots with a
 * browser revision that differs from the one tests execute.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { renderTemplate } from './engine/template.js';
import { fixtureContext } from './engine/template-fixture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CREATE_GCO_APP_ROOT = path.resolve(__dirname, '..');
const DEVKIT_ROOT = path.resolve(CREATE_GCO_APP_ROOT, '../..');
const RUNNER_IMAGE = 'ghcr.io/galanov-and-co/vrt-runner';

interface AlignmentInputs {
  dockerfile: string;
  catalog: string;
  renderedScripts: Record<string, unknown>;
  releaseManifest: Record<string, unknown>;
}

function exactCatalogVersion(catalog: string, packageName: string): string {
  const match = new RegExp(
    `^\\s*'?${packageName}'?:\\s*([\\d.]+)\\s*$`,
    'm',
  ).exec(catalog);
  if (!match) throw new Error(`catalog has no exact ${packageName} version`);
  return match[1]!;
}

function alignmentError(inputs: AlignmentInputs): string | undefined {
  const imageVersion = /^FROM\s+mcr\.microsoft\.com\/playwright:v([\d.]+)\s*$/m.exec(
    inputs.dockerfile,
  )?.[1];
  const playwrightTest = exactCatalogVersion(inputs.catalog, '@playwright/test');
  const playwrightCore = exactCatalogVersion(inputs.catalog, 'playwright-core');
  const releasedVersion = inputs.releaseManifest['packages/vrt-runner'];
  const releasedMajor =
    typeof releasedVersion === 'string' ? releasedVersion.split('.')[0] : undefined;

  if (!imageVersion) return 'Dockerfile must pin mcr.microsoft.com/playwright:v<version>';
  if (!releasedMajor) return 'release manifest must contain packages/vrt-runner';
  if (imageVersion !== playwrightTest || imageVersion !== playwrightCore) {
    return `Playwright mismatch: Dockerfile=${imageVersion}, @playwright/test=${playwrightTest}, playwright-core=${playwrightCore}`;
  }

  for (const name of ['vrt:check', 'vrt:update']) {
    const script = inputs.renderedScripts[name];
    if (typeof script !== 'string' || !script.includes(`${RUNNER_IMAGE}:v${releasedMajor}`)) {
      return `${name} must use ${RUNNER_IMAGE}:v${releasedMajor}`;
    }
  }

  return undefined;
}

function expectAligned(inputs: AlignmentInputs): void {
  const error = alignmentError(inputs);
  if (error) throw new Error(error);
}

async function readInputs(): Promise<AlignmentInputs> {
  const [dockerfile, catalog, template, manifest] = await Promise.all([
    readFile(path.join(DEVKIT_ROOT, 'packages/vrt-runner/Dockerfile'), 'utf-8'),
    readFile(path.join(CREATE_GCO_APP_ROOT, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf-8'),
    renderTemplate(
      path.join(CREATE_GCO_APP_ROOT, 'templates/components/frontend/package.json.eta'),
      { ...fixtureContext, componentName: 'web', componentPath: 'frontend/web' },
    ),
    readFile(path.join(DEVKIT_ROOT, '.release-please-manifest.json'), 'utf-8'),
  ]);

  return {
    dockerfile,
    catalog,
    renderedScripts: (JSON.parse(template) as { scripts?: Record<string, unknown> }).scripts ?? {},
    releaseManifest: JSON.parse(manifest) as Record<string, unknown>,
  };
}

describe('VRT runner alignment — Dockerfile, catalog, rendered scripts, release major', () => {
  it('keeps every independently authored VRT version reference aligned', async () => {
    expectAligned(await readInputs());
  });

  it('rejects a Dockerfile-only Playwright edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace('v1.61.1', 'v1.59.1') }),
      ),
    ).rejects.toThrow('Playwright mismatch');
  });

  it('rejects a catalog-only Playwright edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          catalog: inputs.catalog.replace('playwright-core: 1.61.1', 'playwright-core: 1.59.1'),
        }),
      ),
    ).rejects.toThrow('Playwright mismatch');
  });

  it('rejects a release-manifest-only image-major edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          releaseManifest: { ...inputs.releaseManifest, 'packages/vrt-runner': '3.0.0' },
        }),
      ),
    ).rejects.toThrow('vrt:check must use ghcr.io/galanov-and-co/vrt-runner:v3');
  });

  it('rejects an emitted-script-only image-major edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          renderedScripts: {
            ...inputs.renderedScripts,
            'vrt:check': String(inputs.renderedScripts['vrt:check']).replace(':v2', ':v0'),
          },
        }),
      ),
    ).rejects.toThrow(
      'vrt:check must use ghcr.io/galanov-and-co/vrt-runner:v2',
    );
  });

  it('rejects a vrt:update-only image-major edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          renderedScripts: {
            ...inputs.renderedScripts,
            'vrt:update': String(inputs.renderedScripts['vrt:update']).replace(':v2', ':v0'),
          },
        }),
      ),
    ).rejects.toThrow(
      'vrt:update must use ghcr.io/galanov-and-co/vrt-runner:v2',
    );
  });
});
