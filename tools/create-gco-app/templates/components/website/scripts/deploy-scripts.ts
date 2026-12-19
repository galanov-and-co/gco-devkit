/**
 * The local `deploy:staging` and `deploy:production` scripts, and the plain build's mode, per website mode.
 *
 * Static mode deploys `wrangler.toml` with `--env <env>`. In SSR mode `build:<env>` runs `astro build --mode <env>`,
 * which writes that mode's Build Output to `.cloudflare/output/v1/` (its Worker's name, routes and bindings), and
 * `cf deploy --prebuilt` deploys it as built. `--no-provision` keeps the deploy from creating a resource the config
 * names: the deploys never provision. The shared release's `deploy-workers` deploys an SSR release the same way.
 *
 * `cloudflare.config.ts` throws on a mode it has no case for, and Astro builds in `production` when no mode is given,
 * so in SSR mode the plain `build` names `development` ({@link withBuildMode}): a local build never takes the
 * production routes.
 *
 * `scripts/switch-frontend-mode.ts` is the only caller. It lives in this module for the reason `bundle-input-gate.ts`
 * gives: that file imports `execa`, which the scaffolder does not install.
 */

/** The environments a local deploy script targets. */
export const DEPLOY_ENVIRONMENTS = ['staging', 'production'] as const;

type DeployScripts = Record<`deploy:${(typeof DEPLOY_ENVIRONMENTS)[number]}`, string>;

/** Both deploy scripts for `mode`. */
export function deployScripts(mode: 'static' | 'ssr'): DeployScripts {
  const scripts = {} as DeployScripts;
  for (const env of DEPLOY_ENVIRONMENTS) {
    scripts[`deploy:${env}`] =
      mode === 'ssr'
        ? `pnpm build:${env} && cf deploy --prebuilt --no-provision`
        : `CLOUDFLARE_ENV=${env} pnpm build:${env} && wrangler deploy --env ${env}`;
  }
  return scripts;
}

const PLAIN_BUILD = /\bastro build(?= |$)(?! --mode)/;
const DEVELOPMENT_BUILD = 'astro build --mode development';

type Scripts = Record<string, string | undefined>;

/** `scripts` with the plain `build` in the `development` mode (SSR) or in Astro's default (static). */
export function withBuildMode(mode: 'static' | 'ssr', scripts: Readonly<Scripts>): Scripts {
  const build = scripts['build'];
  if (build === undefined) return { ...scripts };
  const plain = build.replace(DEVELOPMENT_BUILD, 'astro build');
  return {
    ...scripts,
    build: mode === 'ssr' ? plain.replace(PLAIN_BUILD, DEVELOPMENT_BUILD) : plain,
  };
}
