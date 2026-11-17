import { describe, expect, it, vi } from 'vitest';

import { onRequest } from './middleware.ts';

import pkg from '#pkg';

type Context = Parameters<typeof onRequest>[0];

function run(
  isPrerendered: boolean,
  headers: Record<string, string>,
  origin = 'https://example.test',
) {
  const next = vi.fn().mockResolvedValue(new Response('page'));
  const request = new Request(`${origin}/`, { headers });
  const context = { isPrerendered, request, url: new URL(request.url) } as unknown as Context;
  return { result: onRequest(context, next), next };
}

describe('SSR root negotiation', () => {
  it('redirects the root through the user-facing languages, never a pseudo-locale', async () => {
    const { result, next } = run(false, { 'Accept-Language': 'en-XA', Cookie: 'locale=ar-XB' });
    const response = (await result) as Response;
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://example.test/en/');
    expect(response.headers.get('X-Robots-Tag')).toBeNull();
    expect(next).not.toHaveBeenCalled();
  });

  it('marks the root redirect noindex on the staging host', async () => {
    const staging = new URL(pkg.config.STAGING_SITE_URL).origin;
    const { result } = run(false, { 'Accept-Language': 'en' }, staging);
    const response = (await result) as Response;
    expect(response.status).toBe(302);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex');
  });

  it('passes a prerendered page through', async () => {
    const { result, next } = run(true, {});
    expect(await ((await result) as Response).text()).toBe('page');
    expect(next).toHaveBeenCalledOnce();
  });
});
