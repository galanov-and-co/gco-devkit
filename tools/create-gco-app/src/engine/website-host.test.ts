import { describe, expect, it } from 'vitest';
import type { Component } from './template.js';
import { siteHosts, websiteDomainProblem, websiteHost } from './website-host.js';

const website = (name: string, domain?: string): Component => ({
  type: 'website',
  name,
  path: `website/${name}`,
  ...(domain === undefined ? {} : { domain }),
});

describe('websiteHost', () => {
  it('puts the only website on the project domain at its root', () => {
    expect(websiteHost('main', [website('main')], 'example.com')).toEqual({
      host: 'example.com',
      stagingHost: 'staging.example.com',
      zone: 'example.com',
      atRoot: true,
      base: '/',
    });
  });

  it('gives each of several websites on the project domain its own path', () => {
    const components = [website('main'), website('admin')];
    expect(websiteHost('admin', components, 'example.com')).toEqual({
      host: 'example.com',
      stagingHost: 'staging.example.com',
      zone: 'example.com',
      atRoot: false,
      base: '/admin/',
    });
  });

  it('puts a website with a domain of its own at that root, a zone of its own when outside the project domain', () => {
    const components = [website('main'), website('admin'), website('docs', 'docs.example.org')];
    expect(websiteHost('docs', components, 'example.com')).toEqual({
      host: 'docs.example.org',
      stagingHost: 'staging.docs.example.org',
      zone: 'docs.example.org',
      atRoot: true,
      base: '/',
    });
    expect(websiteHost('main', components, 'example.com').base).toBe('/main/');
  });

  it('names the project zone for a subdomain of the project domain', () => {
    const components = [website('main'), website('console', 'console.example.com')];
    expect(websiteHost('console', components, 'example.com')).toMatchObject({
      host: 'console.example.com',
      zone: 'example.com',
      atRoot: true,
    });
    // Not a subdomain: the label boundary counts, not the string suffix.
    expect(websiteHost('console', [website('console', 'myexample.com')], 'example.com').zone).toBe('myexample.com');
  });

  it('leaves the one website left on the project domain at its root', () => {
    const components = [website('www'), website('account', 'account.example.org'), website('console', 'console.example.com')];
    expect(websiteHost('www', components, 'example.com')).toMatchObject({ atRoot: true, base: '/' });
  });

  it('reads a domain equal to the project domain as none', () => {
    const components = [website('main'), website('admin', 'example.com')];
    expect(websiteHost('admin', components, 'example.com')).toMatchObject({ atRoot: false, base: '/admin/' });
    expect(websiteHost('main', components, 'example.com')).toMatchObject({ atRoot: false, base: '/main/' });
  });

  it('reads a name the graph does not hold as a website on the project domain', () => {
    expect(websiteHost('main', [], 'example.com')).toMatchObject({ host: 'example.com', atRoot: false, base: '/main/' });
  });
});

describe('websiteDomainProblem', () => {
  const components = [website('main'), website('account', 'account.example.org')];

  it('accepts a host name of its own', () => {
    expect(websiteDomainProblem('docs', 'docs.example.org', 'example.com', components)).toBeUndefined();
    expect(websiteDomainProblem('console', 'console-stgdev.example.com', 'example.com', components)).toBeUndefined();
    // Its own value, on a re-check of the website that holds it.
    expect(websiteDomainProblem('account', 'account.example.org', 'example.com', components)).toBeUndefined();
  });

  it.each([
    ['Docs.example.org'],
    ['localhost'],
    ['docs.example.org/'],
    ['https://docs.example.org'],
    ['-docs.example.org'],
    ['docs..example.org'],
    // An IP address, the one host whose last label is a number.
    ['docs.example.1'],
    [''],
  ])('refuses %j as no host name', (domain) => {
    expect(websiteDomainProblem('docs', domain, 'example.com', components)).toContain('is not a host name');
  });

  it("refuses the project's own domain", () => {
    expect(websiteDomainProblem('docs', 'example.com', 'example.com', components)).toBe(
      `"example.com" is the project's --domain, which a website without a domain of its own serves on`,
    );
  });

  it("refuses another website's domain", () => {
    expect(websiteDomainProblem('signin', 'account.example.org', 'example.com', components)).toBe(
      `"account.example.org" is website "account"'s domain already`,
    );
  });

  // Two sites collide when one's own host is the other's staging host or the `www.` host its apex redirects from.
  it.each([
    ['staging.example.com', `"staging.example.com" is the staging host of the project`],
    ['staging.account.example.org', `"staging.account.example.org" is the staging host of website "account"`],
    ['www.example.com', `"www.example.com" is the www host of the project`],
    ['www.account.example.org', `"www.account.example.org" is the www host of website "account"`],
  ])("refuses %s, a host another site's domain brings", (domain, problem) => {
    expect(websiteDomainProblem('status', domain, 'example.com', components)).toBe(problem);
  });

  it.each([
    ['staging.example.org', `"example.org" would have the staging host "staging.example.org", which is website "beta"'s domain`],
    ['www.example.org', `"example.org" would have the www host "www.example.org", which is website "beta"'s domain`],
  ])("refuses a domain that brings %s, another site's own", (taken, problem) => {
    expect(websiteDomainProblem('docs', 'example.org', 'example.com', [website('beta', taken)])).toBe(problem);
    expect(websiteDomainProblem('docs', 'example.org', taken, [])).toBe(
      problem.replace(`website "beta"'s domain`, "the project's domain"),
    );
  });

  it('accepts a www or staging host whose bare domain no site serves', () => {
    expect(websiteDomainProblem('docs', 'www.example.org', 'example.com', components)).toBeUndefined();
    expect(websiteDomainProblem('docs', 'staging.example.org', 'example.com', components)).toBeUndefined();
  });
});

describe('siteHosts', () => {
  it('holds the project domain alone when no website has a domain of its own, or there is no website', () => {
    const projectOnly = [{ host: 'example.com', stagingHost: 'staging.example.com', zone: 'example.com' }];
    expect(siteHosts([website('main'), website('admin')], 'example.com')).toEqual(projectOnly);
    expect(siteHosts([], 'example.com')).toEqual(projectOnly);
  });

  it('adds each own domain after the project domain, in graph order, with its zone', () => {
    const components = [
      website('signin', 'account.example.com'),
      { type: 'worker', name: 'api', path: 'edge/workers/api' } as Component,
      website('www'),
      website('docs', 'docs.example.org'),
    ];
    expect(siteHosts(components, 'example.com')).toEqual([
      { host: 'example.com', stagingHost: 'staging.example.com', zone: 'example.com' },
      { host: 'account.example.com', stagingHost: 'staging.account.example.com', zone: 'example.com' },
      { host: 'docs.example.org', stagingHost: 'staging.docs.example.org', zone: 'docs.example.org' },
    ]);
  });
});
