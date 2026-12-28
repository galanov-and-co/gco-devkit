import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { sampleHtml, type SamplePage } from './texts.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

const otherSlash = (path: string) => (path.endsWith('/') ? path.slice(0, -1) : `${path}/`);

/**
 * Serves a build: the pages in its `site.json`, in every language, or else its files, as a built Storybook has them. Like
 * `astro preview`, it answers only below the base path. An address that lacks the slash of its page, or has one too many,
 * redirects to it, as on many servers.
 */
export async function startServer(
  build: string,
  port = 0,
  base = '/',
): Promise<{ url: string } & AsyncDisposable> {
  const site = join(build, 'site.json');
  const pages = existsSync(site)
    ? (JSON.parse(readFileSync(site, 'utf8')) as Record<string, SamplePage>)
    : undefined;
  const server = createServer((request, response) => {
    void (async () => {
      const { pathname: requested, search } = new URL(request.url!, 'http://localhost');
      const root = base.replace(/\/$/, '');
      if (!requested.startsWith(`${root}/`)) {
        response.writeHead(404).end();
        return;
      }
      const pathname = requested.slice(root.length);
      const [, language, path] = /^\/([^/]+)(\/.*)$/.exec(pathname) ?? [];
      if (pathname.startsWith('/moved/')) {
        // As many servers do, with a short page for people.
        response
          .writeHead(302, {
            location: root + pathname.slice(6) + search,
            'content-type': 'text/html',
          })
          .end('Moved');
      } else if (pathname === '/data') {
        await delay(Math.random() * 400);
        response.setHeader('content-type', 'application/json').end('{}');
      } else if (pages && language && path && !pages[path] && pages[otherSlash(path)]) {
        response.writeHead(301, { location: root + otherSlash(pathname) + search }).end();
      } else if (pages && language && path) {
        const page = pages[path];
        response
          .writeHead(page ? 200 : 404, { 'content-type': 'text/html' })
          .end(sampleHtml(page ?? {}, language));
      } else {
        const file = join(build, pathname);
        const found = !!extname(file) && existsSync(file);
        response
          .writeHead(found ? 200 : 404, {
            'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
          })
          .end(found ? readFileSync(file) : '');
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    [Symbol.asyncDispose]: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

if (import.meta.main) {
  const [build, port, base] = process.argv.slice(2);
  if (!base) throw new Error('There is no $BASE');
  await startServer(build!, Number(port), base);
}
