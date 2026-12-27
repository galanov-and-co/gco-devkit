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

  it('logs the mark of a deploy verification, which the root redirect answers', async () => {
    const line = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const { result } = run(false, { 'x-deploy-check': '19283746551-1' });
    expect(((await result) as Response).status).toBe(302);
    expect(line).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ event: 'deploy_check' }),
    );
    line.mockRestore();
  });

  it('redirects the root of a static website under `astro dev`', async () => {
    vi.stubEnv('DEV', true);
    const response = (await run(true, {}).result) as Response;
    vi.unstubAllEnvs();
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://example.test/en/');
  });

  it('passes a prerendered page through in a build', async () => {
    vi.stubEnv('DEV', false);
    const { result, next } = run(true, {});
    expect(await ((await result) as Response).text()).toBe('page');
    vi.unstubAllEnvs();
    expect(next).toHaveBeenCalledOnce();
  });
});
