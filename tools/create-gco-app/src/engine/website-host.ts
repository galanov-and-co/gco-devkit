import type { Component } from './template.js';

/**
 * Where a website serves: its host, the Cloudflare zone its routes name, and its path on that host.
 *
 * A website serves on the project's `--domain` unless its `.gco.spec.json` entry records a `domain` of its own. The
 * websites on the project's domain share it: the only one owns its root, and two or more each own `/<name>/`. A
 * website with its own domain is alone on that host, so it owns its root whatever the project holds. A `domain` equal
 * to the project's is read as none: `create` and `add` refuse to write one.
 */
export interface WebsiteHost {
  /** The production host, `https://<host>` being the site's origin. */
  host: string;
  /** The staging host, `staging.<host>`. */
  stagingHost: string;
  /**
   * The zone the website's routes name: the project's `--domain` for its own host or a subdomain of it, else the
   * website's domain, which is then the apex of a zone of its own.
   */
  zone: string;
  /** Whether the website owns the root of its host. */
  atRoot: boolean;
  /** The serving path, with its trailing slash: `/` at the root, `/<name>/` on a shared host. */
  base: string;
}

/**
 * The website `name` of `components`, served on `projectDomain` unless it records its own `domain`. A name the graph
 * does not hold is read as a website on `projectDomain`, beside the graph's websites there.
 */
export function websiteHost(name: string, components: readonly Component[], projectDomain: string): WebsiteHost {
  const onProjectDomain = (domain: string | undefined): boolean => domain === undefined || domain === projectDomain;
  const own = components.find((c) => c.type === 'website' && c.name === name)?.domain;
  const host = own ?? projectDomain;
  const sharing = components.filter((c) => c.type === 'website' && onProjectDomain(c.domain)).length;
  const atRoot = !onProjectDomain(own) || sharing === 1;
  return { ...placement(host, projectDomain), atRoot, base: atRoot ? '/' : `/${name}/` };
}

/** A host's staging host and the zone its routes name (`WebsiteHost`). */
function placement(host: string, projectDomain: string): Pick<WebsiteHost, 'host' | 'stagingHost' | 'zone'> {
  return {
    host,
    stagingHost: `staging.${host}`,
    zone: host === projectDomain || host.endsWith(`.${projectDomain}`) ? projectDomain : host,
  };
}

/**
 * Every host a website of `components` serves on: the project's `--domain` first, always, then each website's own
 * domain in graph order. A public Worker is routed at its prefix (`apiPrefix`) on each of them, so a website reaches it
 * on its own origin: the generated API client calls the relative prefix.
 */
export function siteHosts(
  components: readonly Component[],
  projectDomain: string,
): Pick<WebsiteHost, 'host' | 'stagingHost' | 'zone'>[] {
  const own = components.flatMap((c) =>
    c.type === 'website' && c.domain !== undefined && c.domain !== projectDomain ? [c.domain] : [],
  );
  return [...new Set([projectDomain, ...own])].map((host) => placement(host, projectDomain));
}

/**
 * A host name: two or more dot-separated labels of lowercase letters, digits and inner hyphens. The last label is no
 * number, which only an IP address ends in.
 */
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!\d+$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Why `domain` cannot be the own domain of website `name`, or undefined when it can: a host name, not the project's
 * `--domain` (a website on it leaves `domain` out), no other website's, and no host another of them brings: beside its
 * production host, a site takes `staging.<host>`, and an apex's production verify needs `www.<host>` to redirect to it.
 * Two Workers must never route one host, so the refusal holds whichever of the two sites is the bare one.
 */
export function websiteDomainProblem(
  name: string,
  domain: string,
  projectDomain: string,
  components: readonly Component[],
): string | undefined {
  if (!HOST_NAME.test(domain)) {
    return `"${domain}" is not a host name such as app.example.com (lowercase letters, digits, hyphens and dots)`;
  }
  if (domain === projectDomain) {
    return `"${domain}" is the project's --domain, which a website without a domain of its own serves on`;
  }
  const other = components.find((c) => c.type === 'website' && c.name !== name && c.domain === domain);
  if (other !== undefined) return `"${domain}" is website "${other.name}"'s domain already`;

  const sites = [
    { host: projectDomain, site: 'the project', domainOf: "the project's domain" },
    ...components.flatMap((c) =>
      c.type === 'website' && c.name !== name && c.domain !== undefined
        ? [{ host: c.domain, site: `website "${c.name}"`, domainOf: `website "${c.name}"'s domain` }]
        : [],
    ),
  ];
  for (const { host, site, domainOf } of sites) {
    for (const kind of ['staging', 'www']) {
      if (domain === `${kind}.${host}`) return `"${domain}" is the ${kind} host of ${site}`;
      if (host === `${kind}.${domain}`) return `"${domain}" would have the ${kind} host "${host}", which is ${domainOf}`;
    }
  }
  return undefined;
}
