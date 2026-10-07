/**
 * The SSR server `t` reads catalogs through `ASSETS` at the frontend's serving base, on a host `astro dev` serves.
 */
import { describe, expect, it } from 'vitest';

import { servedUnder } from './serving-base.ts';

/** An `ASSETS` stand-in that records each URL it is asked for. */
function recording(): { asked: string[]; ASSETS: { fetch(request: Request): Promise<Response> } } {
  const asked: string[] = [];
  return {
    asked,
    ASSETS: {
      fetch(request: Request): Promise<Response> {
        asked.push(request.url);
        return Promise.resolve(new Response('{}'));
      },
    },
  };
}

describe('servedUnder', () => {
  it('prefixes each path with a base, given with or without its trailing slash', async () => {
    for (const base of ['/main', '/main/']) {
      const assets = recording();
      await servedUnder(assets, base).ASSETS.fetch(
        new Request('https://assets.local/_i18n/intl/hy.json'),
      );
      expect(assets.asked).toEqual(['http://localhost/main/_i18n/intl/hy.json']);
    }
  });

  it('leaves a root-served frontend’s paths unchanged', async () => {
    for (const base of ['/', '']) {
      const assets = recording();
      await servedUnder(assets, base).ASSETS.fetch(
        new Request('https://assets.local/_i18n/hy.json'),
      );
      expect(assets.asked).toEqual(['http://localhost/_i18n/hy.json']);
    }
  });

  // Vite answers any other host with 403 "Blocked request", which `catalogFor` reports as a missing catalog.
  it('asks localhost, the host `astro dev` serves, whatever origin catalogFor uses', async () => {
    const assets = recording();
    await servedUnder(assets, '/main').ASSETS.fetch(
      new Request('https://assets.local/_i18n/hy.json?v=1'),
    );
    expect(assets.asked).toEqual(['http://localhost/main/_i18n/hy.json?v=1']);
  });
});
