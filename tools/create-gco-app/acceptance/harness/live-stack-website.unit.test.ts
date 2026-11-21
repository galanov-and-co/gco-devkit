import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getOnHost, pageClientAssets, websiteHost } from './live-stack-website.js';

describe('websiteHost', () => {
  it('names the host Traefik routes one of several websites on', () => {
    expect(websiteHost('admin')).toBe('admin.localhost');
  });
});

describe('getOnHost', () => {
  let server: http.Server;
  let origin: string;
  beforeAll(async () => {
    server = http.createServer((request, response) => {
      response.statusCode = request.url === '/missing' ? 404 : 200;
      response.end(`${request.headers.host ?? ''} ${request.url ?? ''}`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('connects to the origin and names the host, with the origin port, in the Host header', async () => {
    const port = new URL(origin).port;
    await expect(getOnHost(origin, 'main.localhost', '/main/uk/')).resolves.toEqual({
      status: 200,
      body: `main.localhost:${port} /main/uk/`,
    });
  });

  it('returns a non-2xx status with its body rather than throwing', async () => {
    const result = await getOnHost(origin, 'main.localhost', '/missing');
    expect(result.status).toBe(404);
  });

  it('rejects a request the server never answers once its timeout passes', async () => {
    const silent = http.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    try {
      const silentOrigin = `http://127.0.0.1:${String((silent.address() as AddressInfo).port)}`;
      await expect(getOnHost(silentOrigin, 'main.localhost', '/main/uk/', 100)).rejects.toThrow(
        'no response from main.localhost/main/uk/ within 100 ms',
      );
    } finally {
      silent.closeAllConnections();
      await new Promise((resolve) => silent.close(resolve));
    }
  });
});

describe('pageClientAssets', () => {
  // The head `astro dev` serves under a `/main` base: assets at the origin root, entities in attributes.
  const page = `<!DOCTYPE html><html lang="uk"><head>
<link rel="icon" type="image/svg+xml" href="/main/favicon.svg">
<link rel="sitemap" href="/main/sitemap-index.xml">
<link rel="stylesheet" href="/_astro/page.css">
<link rel="canonical" href="https://acceptance.local/main/uk/">
<script type="module" src="/@vite/client"></script>
<script type="module" src="/src/styles/global.css"></script>
<script type="module" src="/src/layouts/BaseLayout.astro?astro&amp;type=script&amp;index=0&amp;lang.ts"></script>
<script type="application/ld+json">{"@context":"https://schema.org"}</script>
<script src="https://cdn.example/x.js"></script>
</head><body></body></html>`;

  it('lists the scripts and stylesheets the page loads from its own origin, decoded', () => {
    expect(pageClientAssets(page)).toEqual([
      '/_astro/page.css',
      '/@vite/client',
      '/src/styles/global.css',
      '/src/layouts/BaseLayout.astro?astro&type=script&index=0&lang.ts',
    ]);
  });

  it('lists nothing for a page that loads no client asset', () => {
    expect(pageClientAssets('<html><head><link rel="icon" href="/favicon.svg"></head></html>')).toEqual([]);
  });
});
