import { describe, expect, it } from 'vitest';

import { deployScripts } from './deploy-scripts.ts';

describe('deployScripts', () => {
  it('deploys wrangler.toml with --env in static mode, as a fresh scaffold does', () => {
    expect(deployScripts('static', '/')).toEqual({
      'deploy:staging':
        'CLOUDFLARE_ENV=staging pnpm build:staging && wrangler deploy --env staging',
      'deploy:production':
        'CLOUDFLARE_ENV=production pnpm build:production && wrangler deploy --env production',
    });
  });

  it.each([
    ['/', 'dist/server/wrangler.json'],
    ['/admin/', 'dist/admin/server/wrangler.json'],
  ])(
    "deploys the build's flattened config with --config and no --env in SSR mode (root %s)",
    (root, config) => {
      const scripts = deployScripts('ssr', root);
      expect(scripts).toEqual({
        'deploy:staging': `CLOUDFLARE_ENV=staging pnpm build:staging && wrangler deploy --config ${config}`,
        'deploy:production': `CLOUDFLARE_ENV=production pnpm build:production && wrangler deploy --config ${config}`,
      });
      for (const body of Object.values(scripts)) expect(body).not.toContain('--env');
    },
  );
});
