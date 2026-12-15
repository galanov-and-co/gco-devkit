/**
 * VRT runner alignment guard.
 *
 * The runner's Playwright image, the scaffold's exact Playwright catalog pins,
 * its rendered VRT commands, and the released runner major are separate files.
 * Reading all four prevents a one-sided update from producing snapshots with a
 * browser revision that differs from the one tests execute.
 *
 * It also holds the run-as-caller contract (gco-devkit#1306) on both sides: the
 * scripts pass `--user "$(id -u):$(id -g)"` and name an exact release tag (a
 * floating `vX` stays at whatever release a machine first pulled, and releases
 * before 2.1.1 fail for a uid with no passwd entry); the image keeps corepack's
 * cache in a COREPACK_HOME outside `/root`, writable by every uid, so that uid
 * runs the baked pnpm offline and can still fetch a different pinned one. And it
 * proves the shared Renovate preset still captures that exact tag, since
 * Renovate is what moves it after each release.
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
const CALLER_USER = '--user "$(id -u):$(id -g)"';
/** The tag after the runner image name, exact or floating. */
const RUNNER_TAG = /ghcr\.io\/galanov-and-co\/vrt-runner:(v\d+(?:\.\d+){0,2})(?=\s)/;
const EXACT_TAG = /^v\d+\.\d+\.\d+$/;
const TEMPLATE_REL_PATH = 'tools/create-gco-app/templates/components/website/package.json.eta';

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

  const tags = new Set<string>();
  for (const name of ['vrt:check', 'vrt:update']) {
    const script = inputs.renderedScripts[name];
    const tag = typeof script === 'string' ? RUNNER_TAG.exec(script)?.[1] : undefined;
    if (!tag || /^v(\d+)/.exec(tag)?.[1] !== releasedMajor) {
      return `${name} must use ${RUNNER_IMAGE}:v${releasedMajor}.<minor>.<patch>`;
    }
    if (!EXACT_TAG.test(tag)) {
      return `${name} must use an exact release tag (vX.Y.Z), not ${tag}: docker run never re-pulls a floating tag it holds`;
    }
    tags.add(tag);
    if (!String(script).includes(CALLER_USER)) return `${name} must run the container as the caller: ${CALLER_USER}`;
  }
  if (tags.size !== 1) return `vrt:check and vrt:update must use the same runner tag, not ${[...tags].join(' and ')}`;

  const corepackHome = /^ENV\s+COREPACK_HOME=(\S+)\s*$/m.exec(inputs.dockerfile)?.[1];
  if (!corepackHome || corepackHome === '/root' || corepackHome.startsWith('/root/')) {
    return 'Dockerfile must set ENV COREPACK_HOME outside /root';
  }
  if (!inputs.dockerfile.includes('chmod -R a+rwX "$COREPACK_HOME"')) {
    return 'Dockerfile must make COREPACK_HOME writable by every uid (chmod -R a+rwX "$COREPACK_HOME"), so a project pinning another pnpm can still fetch it';
  }
  if (!inputs.dockerfile.includes('&& pnpm --version \\\n && chmod -R a+rwX "$COREPACK_HOME"')) {
    return 'Dockerfile must run pnpm --version before the chmod: pnpm 12 downloads its native binary on first run';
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
      path.join(DEVKIT_ROOT, TEMPLATE_REL_PATH),
      { ...fixtureContext, componentName: 'web', componentPath: 'website/web' },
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
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace('v1.65.2', 'v1.59.1') }),
      ),
    ).rejects.toThrow('Playwright mismatch');
  });

  it('rejects a catalog-only Playwright edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          catalog: inputs.catalog.replace('playwright-core: 1.65.2', 'playwright-core: 1.59.1'),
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
    ).rejects.toThrow('vrt:check must use ghcr.io/galanov-and-co/vrt-runner:v3.<minor>.<patch>');
  });

  it('rejects an emitted-script-only image-major edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          renderedScripts: {
            ...inputs.renderedScripts,
            'vrt:check': String(inputs.renderedScripts['vrt:check']).replace(':v2.', ':v0.'),
          },
        }),
      ),
    ).rejects.toThrow(
      'vrt:check must use ghcr.io/galanov-and-co/vrt-runner:v2.<minor>.<patch>',
    );
  });

  it('rejects a script that runs the container as root (seeded mutation)', async () => {
    const inputs = await readInputs();
    for (const name of ['vrt:check', 'vrt:update']) {
      await expect(
        Promise.resolve().then(() =>
          expectAligned({
            ...inputs,
            renderedScripts: {
              ...inputs.renderedScripts,
              [name]: String(inputs.renderedScripts[name]).replace(`${CALLER_USER} `, ''),
            },
          }),
        ),
      ).rejects.toThrow(`${name} must run the container as the caller`);
    }
  });

  it('rejects a floating runner tag, and two scripts on different tags (seeded mutations)', async () => {
    const inputs = await readInputs();
    for (const name of ['vrt:check', 'vrt:update']) {
      await expect(
        Promise.resolve().then(() =>
          expectAligned({
            ...inputs,
            renderedScripts: {
              ...inputs.renderedScripts,
              [name]: String(inputs.renderedScripts[name]).replace(/vrt-runner:v2\.\d+\.\d+/, 'vrt-runner:v2'),
            },
          }),
        ),
      ).rejects.toThrow(`${name} must use an exact release tag (vX.Y.Z), not v2`);
    }
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          renderedScripts: {
            ...inputs.renderedScripts,
            'vrt:update': String(inputs.renderedScripts['vrt:update']).replace(/vrt-runner:v2\.\d+\.\d+/, 'vrt-runner:v2.0.1'),
          },
        }),
      ),
    ).rejects.toThrow('must use the same runner tag');
  });

  it('rejects a corepack cache under /root or one other uids cannot write (seeded mutations)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace(/^ENV COREPACK_HOME=.*$/m, '') }),
      ),
    ).rejects.toThrow('COREPACK_HOME outside /root');
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          dockerfile: inputs.dockerfile.replace(/^ENV COREPACK_HOME=.*$/m, 'ENV COREPACK_HOME=/root/.cache/corepack'),
        }),
      ),
    ).rejects.toThrow('COREPACK_HOME outside /root');
    await expect(
      Promise.resolve().then(() =>
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace(' \\\n && chmod -R a+rwX "$COREPACK_HOME"', '') }),
      ),
    ).rejects.toThrow('writable by every uid');
    // Read-only for other uids: the baked pnpm still runs, a different pinned pnpm cannot be fetched.
    await expect(
      Promise.resolve().then(() =>
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace('chmod -R a+rwX', 'chmod -R a+rX') }),
      ),
    ).rejects.toThrow('writable by every uid');
    // No native binary in the image: every container downloads it, and none runs offline.
    await expect(
      Promise.resolve().then(() =>
        expectAligned({ ...inputs, dockerfile: inputs.dockerfile.replace(' && pnpm --version \\\n', '') }),
      ),
    ).rejects.toThrow('pnpm --version before the chmod');
  });

  it('rejects a vrt:update-only image-major edit (seeded mutation)', async () => {
    const inputs = await readInputs();
    await expect(
      Promise.resolve().then(() =>
        expectAligned({
          ...inputs,
          renderedScripts: {
            ...inputs.renderedScripts,
            'vrt:update': String(inputs.renderedScripts['vrt:update']).replace(':v2.', ':v0.'),
          },
        }),
      ),
    ).rejects.toThrow(
      'vrt:update must use ghcr.io/galanov-and-co/vrt-runner:v2.<minor>.<patch>',
    );
  });
});

/** The subset of a Renovate `customManagers[]` entry this guard reads. */
interface CustomManager {
  fileMatch?: string[];
  managerFilePatterns?: string[];
  matchStrings?: string[];
  depNameTemplate?: string;
  datasourceTemplate?: string;
}

describe('VRT runner tag — Renovate reachability', () => {
  // Renovate is the only thing that moves the exact tag after a release. A
  // manager that stops opening the template, or matches without capturing,
  // leaves every new scaffold on the old image with nothing failing.
  it("the shared preset's manager captures the exact tag from the template and a rendered package.json", async () => {
    const preset = JSON.parse(await readFile(path.join(DEVKIT_ROOT, 'configs/renovate/default.json'), 'utf-8')) as {
      customManagers?: CustomManager[];
    };
    const matching = (preset.customManagers ?? []).filter((m) => m.depNameTemplate === RUNNER_IMAGE);
    expect(matching, `expected exactly one customManager with depNameTemplate "${RUNNER_IMAGE}"`).toHaveLength(1);
    const manager = matching[0]!;
    expect(manager.datasourceTemplate).toBe('docker');
    // `fileMatch` entries are regexes; a `managerFilePatterns` entry is a glob unless `/…/`-delimited.
    const patterns = (manager.managerFilePatterns ?? manager.fileMatch ?? []).map((entry) => {
      const delimited = /^\/(.*)\/([imsuy]*)$/.exec(entry);
      if (manager.managerFilePatterns && !delimited) throw new Error(`managerFilePatterns entry ${entry} is not /…/-delimited`);
      return delimited ? new RegExp(delimited[1]!, delimited[2]) : new RegExp(entry);
    });
    for (const subject of [TEMPLATE_REL_PATH, 'website/web/package.json']) {
      expect(
        patterns.some((pattern) => pattern.test(subject)),
        `no file pattern of the ${RUNNER_IMAGE} manager matches ${subject}`,
      ).toBe(true);
    }

    // Real bytes, as Renovate reads them, and the value Renovate reads: the `currentValue` group.
    const template = await readFile(path.join(DEVKIT_ROOT, TEMPLATE_REL_PATH), 'utf-8');
    const captured = (manager.matchStrings ?? []).flatMap((matchString) =>
      [...template.matchAll(new RegExp(matchString, 'g'))].map((match) => match.groups?.['currentValue']),
    );
    expect(captured, `expected the vrt:check and vrt:update tags captured from ${TEMPLATE_REL_PATH}`).toHaveLength(2);
    for (const value of captured) expect(value).toMatch(EXACT_TAG);
    expect(new Set(captured).size, 'vrt:check and vrt:update must pin one tag').toBe(1);
  });
});
