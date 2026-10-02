import type { AssetsEnv } from '@galanov-and-co/i18n/workers';

/**
 * `assets` as `catalogFor` must see it when this frontend is served under a base: `catalogFor` asks for
 * `/_i18n/<tag>.json`, and a frontend built with `base: '/main'` serves its assets under `/main/`. Each request's
 * path gains the base, without its trailing slash; a frontend served at the root (`/`) passes through unchanged.
 */
export function servedUnder(assets: AssetsEnv, base: string): AssetsEnv {
  const prefix = base.replace(/\/+$/, '');
  if (prefix === '') return assets;
  return {
    ASSETS: {
      fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);
        url.pathname = `${prefix}${url.pathname}`;
        return assets.ASSETS.fetch(new Request(url, request));
      },
    },
  };
}
