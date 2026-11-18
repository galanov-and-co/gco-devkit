import { describe, expect, it } from 'vitest';

import { assetsRoot, stagingNoindexRule, withRule } from './staging-headers.ts';

describe('stagingNoindexRule', () => {
  it('scopes the rule to the staging host under the base', () => {
    expect(stagingNoindexRule('https://staging.example.com', '/admin')).toBe(
      'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n',
    );
    expect(stagingNoindexRule('https://staging.example.com/', '/admin/')).toBe(
      'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n',
    );
  });

  it('covers the whole host at the root base', () => {
    expect(stagingNoindexRule('https://staging.example.com', '/')).toBe(
      'https://staging.example.com/*\n  X-Robots-Tag: noindex\n',
    );
  });

  it('writes nothing without a valid staging URL', () => {
    expect(stagingNoindexRule(undefined, '/admin')).toBeUndefined();
    expect(stagingNoindexRule('', '/admin')).toBeUndefined();
    expect(stagingNoindexRule('staging.example.com', '/admin')).toBeUndefined();
  });
});

describe('withRule', () => {
  const rule = 'https://staging.example.com/admin/*\n  X-Robots-Tag: noindex\n';

  it("adds the rule after the adapter's own rules, once", () => {
    const adapter = '/admin/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n';
    const merged = withRule(adapter, rule);
    expect(merged).toBe(`${adapter}\n${rule}`);
    expect(withRule(merged, rule)).toBe(merged);
  });

  it('is the rule alone when there is no file yet', () => {
    expect(withRule('', rule)).toBe(rule);
  });
});

describe('assetsRoot', () => {
  it("strips the base from the adapter's client directory", () => {
    const client = new URL('file:///app/dist/admin/client/admin/');
    expect(assetsRoot(client, '/admin').href).toBe('file:///app/dist/admin/client/');
  });

  it('keeps a client directory that does not end in the base', () => {
    const client = new URL('file:///app/dist/client/');
    expect(assetsRoot(client, '/').href).toBe('file:///app/dist/client/');
    expect(assetsRoot(client, '/admin').href).toBe('file:///app/dist/client/');
  });
});
