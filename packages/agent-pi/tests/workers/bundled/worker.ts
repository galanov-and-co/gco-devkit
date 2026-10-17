/**
 * The bundled Worker of tests/workers/bundled.integration.test.ts: the live edge case's Worker, and at `/refusals`
 * what `createAgent` says to Claude and to Codex, imported by the package's name, which a Worker's bundler resolves
 * under the `workerd` condition, and by its `/edge` entry.
 */
import { createAgent as byName } from '@galanov-and-co/agent';
import { createAgent as byEdgeEntry } from '@galanov-and-co/agent/edge';

import run from '../../live/edge-worker/worker.js';

type Env = Parameters<typeof run.fetch>[1];

function refusal(create: typeof byName, harness: 'claude' | 'codex'): string {
  try {
    create({ harnesses: { [harness]: { auth: 'subscription' } } });
    return 'accepted';
  } catch (error) {
    return (error as Error).message;
  }
}

export type Refusals = Readonly<Record<'name' | 'edgeEntry', Readonly<Record<string, string>>>>;

export default {
  fetch(request: Request, env: Env): Response | Promise<Response> {
    if (new URL(request.url).pathname !== '/refusals') return run.fetch(request, env);
    return Response.json({
      name: { claude: refusal(byName, 'claude'), codex: refusal(byName, 'codex') },
      edgeEntry: { claude: refusal(byEdgeEntry, 'claude'), codex: refusal(byEdgeEntry, 'codex') },
    } satisfies Refusals);
  },
};
