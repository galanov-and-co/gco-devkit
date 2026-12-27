import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';

import { checksConfig } from './config.ts';
import proveOwnBuilds from './own-build.ts';
import { BRANCH_PORT } from './servers.ts';

it('finds a build below the base path, and names the setting if it is another one', async () => {
  const server = createServer((request, response) =>
    response.writeHead(request.url!.startsWith('/admin/') ? 200 : 404).end('this branch'),
  );
  onTestFinished(() => void server.close());
  await new Promise<void>((resolve) => server.listen(BRANCH_PORT, '127.0.0.1', resolve));
  const prove = (base?: string) => {
    const { metadata = {} } = checksConfig({
      screens: 'pages',
      languages: ['en'],
      build: 'no-such-folder',
      serve: 'serve $BUILD $PORT',
      base,
    });
    return proveOwnBuilds({ metadata });
  };
  await expect(prove('/admin')).resolves.toBeUndefined();
  await expect(prove('/admin/')).resolves.toBeUndefined();
  await expect(prove()).rejects.toThrow('"base" in visual/checks.ts, now /');
  const main = {
    owner: 'main',
    side: { checks: { screens: 'pages', base: '/old' } },
    port: BRANCH_PORT,
  };
  await expect(proveOwnBuilds({ metadata: { served: [main] } })).rejects.toThrow(
    'main has to be served from /old/, its own base path: add --base $BASE to "serve"',
  );
  await expect(prove('/shop')).rejects.toThrow('"base" in visual/checks.ts, now /shop');
  expect(() => prove('admin')).toThrow('has to start with /');
});
