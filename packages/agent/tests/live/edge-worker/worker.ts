/**
 * The live edge case's Worker: one Pi run at the `all` level on the key its binding holds, passed to `createAgent`
 * in code. It answers with the run's events and with `out.txt` as the request's own file system holds it after the
 * run, and says what the decoy bindings look like from inside, so the case knows they were there to be read.
 */
import { readFileSync } from 'node:fs';

import { builtin, createAgent, type RunStreamEvent } from '@galanov-and-co/agent';

interface Env {
  readonly AGENT_LIVE_FAL_KEY: string;
  readonly FAL_KEY: string;
  readonly OPENROUTER_API_KEY: string;
}

interface Asked {
  readonly input: string;
  readonly output: Readonly<Record<string, unknown>>;
  readonly model: string;
}

export interface Answered {
  readonly runId: string;
  readonly events: readonly RunStreamEvent[];
  /** `/tmp/agent/<runId>/out.txt`, or the failure reading it. */
  readonly file: string;
  /** The decoy variables as `process.env` holds them in the Worker. */
  readonly environment: Readonly<Record<string, string | undefined>>;
}

function fileOf(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    return `unread: ${(error as Error).message}`;
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const asked = (await request.json()) as Asked;
    const agent = createAgent({
      harnesses: { pi: { auth: { provider: 'fal', apiKey: env.AGENT_LIVE_FAL_KEY } } },
      tools: [builtin('all')],
    });
    const run = agent.run({
      input: asked.input,
      model: { harness: 'pi', id: asked.model },
      output: asked.output,
      tooling: 'builtin',
    });
    const events: RunStreamEvent[] = [];
    for await (const event of run) events.push(event);
    return Response.json({
      runId: run.runId,
      events,
      file: fileOf(`/tmp/agent/${run.runId}/out.txt`),
      environment: {
        FAL_KEY: process.env['FAL_KEY'],
        OPENROUTER_API_KEY: process.env['OPENROUTER_API_KEY'],
      },
    } satisfies Answered);
  },
};
