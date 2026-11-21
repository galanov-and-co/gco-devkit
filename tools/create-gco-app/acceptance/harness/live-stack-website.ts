/**
 * Reaching one of several websites through the live stack's Traefik.
 *
 * With two or more websites each owns the host `<name>.localhost`, every path on it, and keeps its Astro `base`
 * `/<name>` (`src/scaffold/project-files/compose.ts`): `astro dev` loads `/@vite/client`, `/src/...` and `/@fs/...`
 * from the origin root whatever its base. A browser resolves `*.localhost` itself; a request from Node must not
 * lean on the system resolver, so it connects to Traefik's own address and names the website in the `Host` header.
 * `fetch` cannot do that: it replaces a `Host` header with the URL's, so this goes through `node:http`.
 */

import http from 'node:http';

/** The host Traefik routes one of several websites on. */
export function websiteHost(name: string): string {
  return `${name}.localhost`;
}

/**
 * GET `pathname` from `origin` (Traefik's `http://localhost:<port>`) as a request to `host`, with the origin's port,
 * as a browser on `http://<host>:<port>` would send it. Any status resolves; a connection failure rejects, and so
 * does a connection that stays silent for `timeoutMs`.
 */
export function getOnHost(
  origin: string,
  host: string,
  pathname: string,
  timeoutMs = 30_000,
): Promise<{ status: number; body: string }> {
  const target = new URL(origin);
  return new Promise((resolve, reject) => {
    const request = http.get(
      {
        hostname: target.hostname,
        port: target.port,
        path: pathname,
        headers: { host: target.port === '' ? host : `${host}:${target.port}` },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') }),
        );
        response.on('error', reject);
      },
    );
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`no response from ${host}${pathname} within ${String(timeoutMs)} ms`));
    });
    request.on('error', reject);
  });
}

/** An attribute value as the HTML parser reads it: the entities Astro writes into a URL decoded. */
function attributeValue(raw: string): string {
  return raw.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#39;', "'");
}

/**
 * The scripts and stylesheets a page loads from its own origin, in document order: each `<script src>` and each
 * `<link rel="stylesheet" href>` whose URL starts with a single `/`. Icons, the sitemap and canonical links are
 * not loaded by the page and are left out, as is anything on another origin.
 */
export function pageClientAssets(html: string): string[] {
  const assets: string[] = [];
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) {
    const isScript = tag.startsWith('<script');
    if (!isScript && !/\brel=["']?stylesheet\b/.test(tag)) continue;
    const url = new RegExp(`\\b${isScript ? 'src' : 'href'}="([^"]*)"`).exec(tag)?.[1];
    if (url === undefined || !url.startsWith('/') || url.startsWith('//')) continue;
    assets.push(attributeValue(url));
  }
  return assets;
}
