import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';

import proveOwnBuilds from './own-build.ts';
import { BRANCH_PORT } from './servers.ts';

it('says why a site with a base path is refused', async () => {
  const server = createServer((request, response) =>
    response.writeHead(request.url!.startsWith('/base/') ? 200 : 404).end('this branch'),
  );
  onTestFinished(() => void server.close());
  await new Promise<void>((resolve) => server.listen(BRANCH_PORT, '127.0.0.1', resolve));
  await expect(proveOwnBuilds()).rejects.toThrow('without a base path');
});
