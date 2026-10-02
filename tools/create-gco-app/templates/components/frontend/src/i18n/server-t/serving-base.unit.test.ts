/**
 * The SSR server `t` reads catalogs through `ASSETS` at the frontend's serving base.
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
      expect(assets.asked).toEqual(['https://assets.local/main/_i18n/intl/hy.json']);
    }
  });

  it('leaves a root-served frontend’s paths unchanged', async () => {
    for (const base of ['/', '']) {
      const assets = recording();
      expect(servedUnder(assets, base)).toBe(assets);
      await servedUnder(assets, base).ASSETS.fetch(
        new Request('https://assets.local/_i18n/hy.json'),
      );
      expect(assets.asked).toEqual(['https://assets.local/_i18n/hy.json']);
    }
  });
});
