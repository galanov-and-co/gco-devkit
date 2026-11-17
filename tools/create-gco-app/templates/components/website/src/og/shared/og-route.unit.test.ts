import { describe, expect, it } from 'vitest';

import { isOgImageRoute } from './og-route';

import { getOGImagePath } from '@/utils/seo.ts';

describe('isOgImageRoute', () => {
  // What `src/pages/og/[...route].ts` receives for the URL every page advertises: the path after `og/`.
  const advertised = getOGImagePath('').replace(/^\/og\//, '');

  it('accepts the route of the URL the pages advertise, under any base', () => {
    expect(advertised).not.toContain('/');
    expect(isOgImageRoute(advertised)).toBe(true);
    expect(getOGImagePath('main/')).toBe(`/main/og/${advertised}`);
  });

  it.each([
    ['the name without its extension', advertised.replace(/\.png$/, '')],
    ['another case', advertised.toUpperCase().replace(/\.PNG$/, '.png')],
    ['a deeper path', `a/${advertised}`],
    ['a doubled extension', `${advertised}.png`],
    ['no route', undefined],
  ])('refuses %s', (_, route) => {
    expect(route).not.toBe(advertised);
    expect(isOgImageRoute(route)).toBe(false);
  });
});
