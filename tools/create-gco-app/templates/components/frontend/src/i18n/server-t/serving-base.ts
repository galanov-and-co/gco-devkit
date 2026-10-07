import type { AssetsEnv } from '@galanov-and-co/i18n/workers';

/**
 * `assets` as `catalogFor` must see it: `catalogFor` asks for `/_i18n/<tag>.json` at its own origin. A frontend
 * built with `base: '/main'` serves its assets under `/main/`, so each request's path gains the base, without its
 * trailing slash. Each request also goes to `localhost`: under `astro dev`, `ASSETS` is answered by Vite, which
 * refuses any other host with a 403, and a deployed `ASSETS` reads the path alone.
 */
export function servedUnder(assets: AssetsEnv, base: string): AssetsEnv {
  const prefix = base.replace(/\/+$/, '');
  return {
    ASSETS: {
      fetch(request: Request): Promise<Response> {
        const url = new URL(request.url);
        url.protocol = 'http:';
        url.host = 'localhost';
        url.pathname = `${prefix}${url.pathname}`;
        return assets.ASSETS.fetch(new Request(url, request));
      },
    },
  };
}
