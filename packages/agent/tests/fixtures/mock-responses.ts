// A local Responses API server for the Codex integration test (phase-4-codex.md step 13): it records each request's
// body and answers every `POST …/responses` with one streamed item: the next queued one, else the message `ok`. Codex reaches it through a
// temp `CODEX_HOME` whose `config.toml` names it as the model provider; no request leaves the machine.
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockResponses {
  /** The provider's base URL, `http://127.0.0.1:<port>/v1`. */
  readonly baseUrl: string;
  /** Every `…/responses` request body, parsed, in order. */
  readonly bodies: Record<string, unknown>[];
  /** Every request's method and path, in order. */
  readonly requests: string[];
  /** Items the next responses answer with, in order; once empty, each answer is the `ok` message. */
  readonly queue: OutputItem[];
  close(): Promise<void>;
}

const read = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
};

const event = (type: string, data: Record<string, unknown>): string =>
  `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;

/** An output item the mock answers with in place of its `ok` message. */
export type OutputItem = Record<string, unknown>;

/** The assistant message saying `ok`. */
const okMessage = (n: number): OutputItem => ({
  type: 'message',
  role: 'assistant',
  id: `msg_${String(n)}`,
  content: [{ type: 'output_text', text: 'ok' }],
});

/** A call of Codex's `exec` tool running `code` (a custom tool call, as the vendor's rollouts show it). */
export const execCall = (callId: string, code: string): OutputItem => ({
  type: 'custom_tool_call',
  id: `ctc_${callId}`,
  call_id: callId,
  name: 'exec',
  input: code,
  status: 'completed',
});

/** One response: its item (the `ok` message by default), then completion with usage. */
function stream(n: number, item: OutputItem): string {
  const id = `resp_${String(n)}`;
  return [
    event('response.created', { response: { id } }),
    event('response.output_item.done', { item }),
    event('response.completed', {
      response: {
        id,
        usage: {
          input_tokens: 1,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 2,
        },
      },
    }),
  ].join('');
}

export async function startMockResponses(): Promise<MockResponses> {
  const bodies: Record<string, unknown>[] = [];
  const requests: string[] = [];
  const queue: OutputItem[] = [];
  const server: Server = createServer((request, response) => {
    void (async () => {
      const text = await read(request);
      requests.push(`${request.method ?? ''} ${request.url ?? ''}`);
      if (request.method === 'POST' && (request.url ?? '').endsWith('/responses')) {
        bodies.push(JSON.parse(text) as Record<string, unknown>);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.end(stream(bodies.length, queue.shift() ?? okMessage(bodies.length)));
        return;
      }
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end('{"error":{"message":"not served by the mock"}}');
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/v1`,
    bodies,
    requests,
    queue,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
