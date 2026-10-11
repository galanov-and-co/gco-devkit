import { describe, expect, it } from 'vitest';

import { withBundleInputGate } from './bundle-input-gate.ts';
import {
  bundledScript,
  WORKER_BUNDLE_COMMAND,
  WORKER_BUNDLE_SCRIPT,
  withBundleIgnored,
  withWorkerBundle,
} from './worker-bundle.ts';

/** The scripts before any bundle step, as far as the step reads them. */
const BARE = {
  'i18n:sync': 'gco-i18n sync --root ../.. --component web',
  dev: 'pnpm i18n:sync && dotenv -- astro dev',
  build: 'pnpm i18n:sync && dotenv -- astro build && tsx scripts/i18n/assert-build.ts',
  'build:staging':
    'pnpm i18n:sync && dotenv -- astro build --mode staging && tsx scripts/i18n/assert-build.ts',
  'build:production':
    'pnpm i18n:sync && dotenv -- astro build --mode production && tsx scripts/i18n/assert-build.ts',
  preview: 'astro preview',
};

const CALL = ` && pnpm ${WORKER_BUNDLE_SCRIPT}`;

const STATIC = {
  ...BARE,
  build: `${BARE.build}${CALL}`,
  'build:staging': `${BARE['build:staging']}${CALL}`,
  'build:production': `${BARE['build:production']}${CALL}`,
  [WORKER_BUNDLE_SCRIPT]: WORKER_BUNDLE_COMMAND,
};

/** `scripts` without `name`. */
const without = (scripts: Record<string, string>, name: string) =>
  Object.fromEntries(Object.entries(scripts).filter(([key]) => key !== name));

/** The composition `switch-frontend-mode.ts` applies: the gate first, then the bundle step. */
const both = (mode: 'static' | 'ssr', scripts: Record<string, string | undefined>) =>
  withWorkerBundle(mode, withBundleInputGate(mode, scripts));

describe('withWorkerBundle', () => {
  it('bundles the Worker after every static build', () => {
    expect(withWorkerBundle('static', BARE)).toEqual(STATIC);
  });

  it('takes the step and its script out for SSR', () => {
    expect(withWorkerBundle('ssr', STATIC)).toEqual(BARE);
  });

  it('changes nothing on a second switch to the same mode', () => {
    expect(withWorkerBundle('static', STATIC)).toEqual(STATIC);
    expect(withWorkerBundle('ssr', BARE)).toEqual(BARE);
  });

  it('leaves a build script a project does not declare undeclared', () => {
    expect(Object.keys(withWorkerBundle('static', without(BARE, 'build:staging')))).not.toContain(
      'build:staging',
    );
  });

  it('refuses a project with no build script', () => {
    expect(() => withWorkerBundle('static', without(BARE, 'build'))).toThrow('no "build" script');
  });

  it('round-trips with the bundle-input gate: static to SSR to static gives the static scripts back', () => {
    const ssr = both('ssr', STATIC);
    for (const name of ['build', 'build:staging', 'build:production'] as const) {
      expect(ssr[name], `${name} in SSR mode`).not.toContain(CALL);
      expect(ssr[name], `${name} in SSR mode`).toMatch(/&& pnpm i18n:bundle-inputs$/);
    }
    expect(Object.keys(ssr)).not.toContain(WORKER_BUNDLE_SCRIPT);
    expect(both('static', ssr)).toEqual(STATIC);
    expect(both('static', STATIC)).toEqual(STATIC);
  });
});

describe('withBundleIgnored', () => {
  it('appends the bundle directory to the lines the build wrote', () => {
    expect(withBundleIgnored('**/en-XA/\n_i18n/en-XA.json\n')).toBe(
      '**/en-XA/\n_i18n/en-XA.json\n_worker/\n',
    );
  });

  it('ends an unterminated last line first', () => {
    expect(withBundleIgnored('**/en-XA/')).toBe('**/en-XA/\n_worker/\n');
  });

  it('writes the one line into an empty file', () => {
    expect(withBundleIgnored('')).toBe('_worker/\n');
  });

  it('lists it once, however it was listed', () => {
    expect(withBundleIgnored('_worker/\n')).toBe('_worker/\n');
    expect(withBundleIgnored('/_worker/\n')).toBe('/_worker/\n');
  });
});

describe('bundledScript', () => {
  it('is the one script wrangler wrote, beside its map and README', () => {
    expect(bundledScript(['README.md', 'locale-router.js', 'locale-router.js.map'])).toBe(
      'locale-router.js',
    );
  });

  it('refuses an outdir with no script or several', () => {
    expect(() => bundledScript(['README.md'])).toThrow('found 0');
    expect(() => bundledScript(['a.js', 'b.mjs'])).toThrow('found 2: ["a.js","b.mjs"]');
  });
});
