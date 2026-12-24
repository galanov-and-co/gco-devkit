import { describe, expect, it } from 'vitest';

import { deployScripts, withBuildMode } from './deploy-scripts.ts';

describe('deployScripts', () => {
  it('deploys wrangler.toml with --env in static mode, as a fresh scaffold does', () => {
    expect(deployScripts('static')).toEqual({
      'deploy:staging':
        'CLOUDFLARE_ENV=staging pnpm build:staging && wrangler deploy --env staging',
      'deploy:production':
        'CLOUDFLARE_ENV=production pnpm build:production && wrangler deploy --env production',
    });
  });

  it("deploys the mode's Build Output with cf in SSR mode, provisioning nothing", () => {
    expect(deployScripts('ssr')).toEqual({
      'deploy:staging': 'pnpm build:staging && cf deploy --prebuilt --no-provision',
      'deploy:production': 'pnpm build:production && cf deploy --prebuilt --no-provision',
    });
  });
});

describe('withBuildMode', () => {
  const scripts = {
    build: 'pnpm i18n:sync && dotenv -- astro build && tsx scripts/i18n/assert-build.ts',
    'build:staging': 'pnpm i18n:sync && dotenv -- astro build --mode staging',
    dev: 'pnpm i18n:sync && dotenv -- astro dev',
  };

  it('names the development mode in the plain build in SSR mode', () => {
    expect(withBuildMode('ssr', scripts)).toEqual({
      ...scripts,
      build:
        'pnpm i18n:sync && dotenv -- astro build --mode development && tsx scripts/i18n/assert-build.ts',
    });
  });

  it('gives static mode back the plain build, and is idempotent both ways', () => {
    const ssr = withBuildMode('ssr', scripts);
    expect(withBuildMode('ssr', ssr)).toEqual(ssr);
    expect(withBuildMode('static', ssr)).toEqual(scripts);
    expect(withBuildMode('static', scripts)).toEqual(scripts);
  });
});
