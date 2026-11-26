/**
 * The local `deploy:staging` and `deploy:production` scripts, per mode.
 *
 * Static mode deploys `wrangler.toml` with `--env <env>`. In SSR mode a build run with `CLOUDFLARE_ENV=<env>` writes
 * `dist/[<name>/]server/wrangler.json` with that environment flattened into it (its name, routes and bindings). That
 * file is deployed with `--config` and no `--env`: wrangler applies `--env` to it again and names the Worker
 * `<name>-<env>-<env>`. The shared release's `deploy-workers` reads an SSR release the same way.
 *
 * `scripts/switch-frontend-mode.ts` is the only caller. It lives in this module for the reason `bundle-input-gate.ts`
 * gives: that file imports `execa`, which the scaffolder does not install.
 */

/** The environments a local deploy script targets. */
export const DEPLOY_ENVIRONMENTS = ['staging', 'production'] as const;

type DeployScripts = Record<`deploy:${(typeof DEPLOY_ENVIRONMENTS)[number]}`, string>;

/**
 * Both deploy scripts for `mode`. `componentRoot` is the website's root, `/` for the only website and `/<name>/` for
 * one of several (`src/i18n/component-root.ts`): Astro's `outDir` is `dist` under it.
 */
export function deployScripts(mode: 'static' | 'ssr', componentRoot: string): DeployScripts {
  const scripts = {} as DeployScripts;
  for (const env of DEPLOY_ENVIRONMENTS) {
    const target =
      mode === 'ssr' ? `--config dist${componentRoot}server/wrangler.json` : `--env ${env}`;
    scripts[`deploy:${env}`] =
      `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy ${target}`;
  }
  return scripts;
}
