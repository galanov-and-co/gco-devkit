/** A Worker that answers with one Pi run: the bundle test builds it and measures what the package costs it. */
import { createAgent } from '@galanov-and-co/agent';

import { pi } from '@galanov-and-co/agent-pi';

interface Env {
  readonly FAL_API_KEY: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const agent = createAgent({
      harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: env.FAL_API_KEY } }) },
    });
    const run = agent.run({
      input: await request.text(),
      model: { harness: 'pi', id: 'openai/gpt-5-nano' },
      tooling: 'none',
    });
    for await (const event of run) if (event.type === 'done') return new Response(event.text);
    return new Response('the run failed', { status: 502 });
  },
};
