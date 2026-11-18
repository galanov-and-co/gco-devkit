import { describe, expect, it } from 'vitest';

import { withStagingNoindex } from './staging-noindex.ts';

const STAGING = 'https://staging.example.com';

describe('withStagingNoindex', () => {
  it('marks a response on the staging host noindex, keeping status and body', async () => {
    const response = new Response('page', {
      status: 201,
      headers: { 'Content-Type': 'text/html' },
    });
    const marked = withStagingNoindex(
      response,
      new URL('https://staging.example.com/en/'),
      STAGING,
    );
    expect(marked.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(marked.headers.get('Content-Type')).toBe('text/html');
    expect(marked.status).toBe(201);
    expect(await marked.text()).toBe('page');
  });

  it('marks a redirect, whose headers are immutable', () => {
    const redirect = Response.redirect('https://staging.example.com/en/', 302);
    const marked = withStagingNoindex(redirect, new URL('https://staging.example.com/'), STAGING);
    expect(marked.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(marked.headers.get('Location')).toBe('https://staging.example.com/en/');
  });

  it('leaves the production host, and a missing or malformed staging URL, untouched', () => {
    const response = new Response('page');
    const production = new URL('https://example.com/en/');
    expect(withStagingNoindex(response, production, STAGING)).toBe(response);
    const staging = new URL('https://staging.example.com/en/');
    expect(withStagingNoindex(response, staging, undefined)).toBe(response);
    expect(withStagingNoindex(response, staging, 'not a url')).toBe(response);
  });
});
