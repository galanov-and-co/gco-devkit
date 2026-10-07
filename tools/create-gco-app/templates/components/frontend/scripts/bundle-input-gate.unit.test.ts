import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  BUNDLE_INPUT_GATE_SCRIPT,
  BUNDLE_INPUT_RECORD,
  withBundleInputGate,
} from './bundle-input-gate.ts';

const CLI = 'gco-i18n';

/**
 * `i18n:sync` as `package.json.eta` renders it for a frontend named `web`, with its product root. It is
 * put together from the command's name so that no line of this file spells a sync call: a check that
 * every sync call in a component's scripts names that component reads script files by the line, and
 * would take one written out here for a call that names another component.
 */
const syncScript = (root: string): string => `${CLI} sync --root ${root} --component web`;

/** The scripts `package.json.eta` renders for a frontend at `frontend/<name>`, as far as the gate reads them. */
const STATIC = {
  'i18n:sync': syncScript('../..'),
  dev: 'pnpm i18n:sync && dotenv -- astro dev',
  build: 'pnpm i18n:sync && dotenv -- astro build && tsx scripts/i18n/assert-build.ts',
  'build:staging':
    'pnpm i18n:sync && dotenv -- astro build --mode staging && tsx scripts/i18n/assert-build.ts',
  'build:production':
    'pnpm i18n:sync && dotenv -- astro build --mode production && tsx scripts/i18n/assert-build.ts',
  preview: 'astro preview',
};

const GATE = `gco-i18n bundle-inputs --root ../.. --record ${BUNDLE_INPUT_RECORD}`;

function without(name: keyof typeof STATIC): Record<string, string> {
  return Object.fromEntries(Object.entries(STATIC).filter(([key]) => key !== name));
}

describe('withBundleInputGate', () => {
  it('runs the gate after every SSR build, on the record the mode fragment writes', () => {
    expect(withBundleInputGate('ssr', STATIC)).toEqual({
      ...STATIC,
      build: `${STATIC.build} && pnpm ${BUNDLE_INPUT_GATE_SCRIPT}`,
      'build:staging': `${STATIC['build:staging']} && pnpm ${BUNDLE_INPUT_GATE_SCRIPT}`,
      'build:production': `${STATIC['build:production']} && pnpm ${BUNDLE_INPUT_GATE_SCRIPT}`,
      [BUNDLE_INPUT_GATE_SCRIPT]: GATE,
    });
  });

  it('reads the product root from the sync script, wherever the frontend sits', () => {
    const nested = { ...STATIC, 'i18n:sync': syncScript('../../..') };
    expect(withBundleInputGate('ssr', nested)[BUNDLE_INPUT_GATE_SCRIPT]).toBe(
      `gco-i18n bundle-inputs --root ../../.. --record ${BUNDLE_INPUT_RECORD}`,
    );
  });

  it('leaves a static build without it, and gives back the scripts a switch to SSR took', () => {
    expect(withBundleInputGate('static', STATIC)).toEqual(STATIC);
    const roundTrip = withBundleInputGate('static', withBundleInputGate('ssr', STATIC));
    expect(roundTrip).toEqual(STATIC);
    expect(Object.keys(roundTrip)).toEqual(Object.keys(STATIC));
  });

  it('is the same after a second switch to the same mode', () => {
    const ssr = withBundleInputGate('ssr', STATIC);
    expect(withBundleInputGate('ssr', ssr)).toEqual(ssr);
  });

  it('refuses to guess the product root', () => {
    const withoutSync = without('i18n:sync');
    expect(() => withBundleInputGate('ssr', withoutSync)).toThrow(/i18n:sync/);
    const withoutRoot = { ...STATIC, 'i18n:sync': `${CLI} sync --component web` };
    expect(() => withBundleInputGate('ssr', withoutRoot)).toThrow(/--root/);
    expect(withBundleInputGate('static', withoutSync)).toEqual(withoutSync);
  });

  it('refuses a project with no build script to run it from', () => {
    expect(() => withBundleInputGate('ssr', without('build'))).toThrow(/"build"/);
  });
});

describe('the record', () => {
  it('is the file the SSR mode fragment has the build write', async () => {
    const fragment = await readFile(
      path.join(import.meta.dirname, '../src/config/modes/ssr-workers.ts'),
      'utf-8',
    );
    expect(fragment).toContain("import { bundleInputsPlugin } from '@galanov-and-co/i18n/build';");
    expect(fragment).toContain(
      `plugins: [bundleInputsPlugin({ outFile: '${BUNDLE_INPUT_RECORD}' })],`,
    );
  });
});
