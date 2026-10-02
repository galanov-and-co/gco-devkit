import { describe, expect, it, vi } from 'vitest';

import { onRequest } from './middleware.ts';

type Context = Parameters<typeof onRequest>[0];

function run(isPrerendered: boolean, headers: Record<string, string>) {
  const next = vi.fn().mockResolvedValue(new Response('page'));
  const context = {
    isPrerendered,
    request: new Request('https://example.test/', { headers }),
  } as unknown as Context;
  return { result: onRequest(context, next), next };
}

describe('SSR root negotiation', () => {
  it('redirects the root through the user-facing languages, never a pseudo-locale', async () => {
    const { result, next } = run(false, { 'Accept-Language': 'en-XA', Cookie: 'locale=ar-XB' });
    const response = (await result) as Response;
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('https://example.test/en/');
    expect(next).not.toHaveBeenCalled();
  });

  it('passes a prerendered page through', async () => {
    const { result, next } = run(true, {});
    expect(await ((await result) as Response).text()).toBe('page');
    expect(next).toHaveBeenCalledOnce();
  });
});
