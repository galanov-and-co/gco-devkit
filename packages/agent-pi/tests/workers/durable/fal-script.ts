// The outbound service of tests/workers/durable, on the Node side (vitest.workers.config.ts): every request the
// Durable Object or a test sends leaves `workerd` through it. It plays fal on scripted answers, by scenario, and
// logs each request with the Node clock's time of arrival, so a test reads how many subrequests a wait made and
// when they came.
//
// A scenario is named by the key its requests carry (`Authorization: Key <scenario>`), or, for a request that
// carries none, by the first segment of its path, which the script itself put in the URL it answered with. So the
// files of the project, which run at once, never share a scenario.
//
// The control host, `https://fal-script.test`:
//   POST /scenario    { name, ...Scenario }   sets a scenario's answers and clears its log
//   POST /mark        { name, mark }          records the Node clock's time of a mark
//   POST /report      { name, ...anything }   what the Durable Object reports, with its time
//   GET  /log?name=   the scenario's requests, marks and reports
//   GET  /until?name=&report=&ms=   held until the scenario has that report, or `ms` passed; then its log
//
// It is Miniflare's Node handler form, `{ node(req, res) }`, so a scripted connection failure is a real one: the
// socket is destroyed before any reply, and `workerd`'s `fetch` rejects as it does on a connection that fails. A
// fetch-style service cannot do that: Miniflare answers a throw with a 500 and ends a failing body cleanly.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import {
  NOTE,
  OUTPUT_PNG,
  UNIT_PRICE,
  type Logged,
  type Scenario,
  type ScenarioLog,
  type Step,
  SCRIPT_HOST,
} from './script.js';

/** What the script answers to a request whose connection it fails. */
const CUT = Symbol('cut');

interface State {
  scenario: Scenario;
  requests: Logged[];
  marks: Record<string, number>;
  reports: (Record<string, unknown> & { at: number })[];
  uploads: number;
  jobs: Map<string, number>;
  waiters: (() => void)[];
}

function stepOf(method: string, url: URL): Step {
  if (url.origin === 'https://rest.fal.ai' && url.pathname === '/storage/upload/initiate')
    return 'initiate';
  if (url.origin === 'https://storage.example' && method === 'PUT') return 'upload';
  if (url.origin === 'https://api.fal.ai' && url.pathname === '/v1/storage/files/sign')
    return 'sign';
  if (url.origin === 'https://api.fal.ai' && url.pathname === '/v1/models/pricing')
    return 'pricing';
  if (url.origin === 'https://files.example') return 'download';
  if (url.origin === 'https://fal.run' && url.pathname.endsWith('/chat/completions')) return 'chat';
  if (url.origin === 'https://queue.fal.run') {
    if (!url.pathname.includes('/requests/')) return method === 'POST' ? 'submit' : 'other';
    return url.pathname.endsWith('/status') ? 'status' : 'result';
  }
  return 'other';
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

const sse = (delta: object, finish: string | null): string =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

/** A streamed chat reply in which the model calls `tool` once with `args`. */
function calling(tool: string, args: object, id: string): string {
  return [
    sse(
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            index: 0,
            id,
            type: 'function',
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      },
      null,
    ),
    sse({ role: 'assistant', content: '' }, 'tool_calls'),
    'data: [DONE]\n\n',
  ].join('');
}

/** A streamed chat reply whose final answer is `text`. */
const answering = (text: string): string =>
  [sse({ role: 'assistant', content: text }, null), sse({}, 'stop'), 'data: [DONE]\n\n'].join('');

/** A control body without the scenario's name. */
function without(body: Record<string, unknown>): Record<string, unknown> {
  const rest = { ...body };
  delete rest['name'];
  return rest;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function script(): (request: Request) => Promise<Response | typeof CUT> {
  const states = new Map<string, State>();
  const stateOf = (name: string): State => {
    let state = states.get(name);
    if (state === undefined) {
      state = {
        scenario: {},
        requests: [],
        marks: {},
        reports: [],
        uploads: 0,
        jobs: new Map(),
        waiters: [],
      };
      states.set(name, state);
    }
    return state;
  };
  const logOf = (state: State): ScenarioLog => ({
    requests: state.requests,
    marks: state.marks,
    reports: state.reports,
  });

  const control = async (url: URL, text: string): Promise<Response> => {
    const body = (text === '' ? {} : JSON.parse(text)) as { name?: string } & Record<
      string,
      unknown
    >;
    const name = body.name ?? url.searchParams.get('name') ?? '';
    const state = stateOf(name);
    switch (url.pathname) {
      case '/scenario': {
        states.delete(name);
        stateOf(name).scenario = without(body);
        return Response.json({ scenario: name });
      }
      case '/mark':
        state.marks[String(body['mark'])] = Date.now();
        return Response.json(logOf(state));
      case '/report': {
        state.reports.push({ ...without(body), at: Date.now() });
        for (const wake of state.waiters.splice(0)) wake();
        return Response.json({ reported: state.reports.length });
      }
      case '/log':
        return Response.json(logOf(state));
      case '/until': {
        const report = url.searchParams.get('report') ?? '';
        const ms = Number(url.searchParams.get('ms') ?? '30000');
        const has = (): boolean => state.reports.some((entry) => entry['report'] === report);
        const until = Date.now() + ms;
        while (!has() && Date.now() < until)
          // The timer is cleared on a report: left running, it holds the test process open after the last test.
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, until - Date.now());
            state.waiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
        return Response.json(logOf(state));
      }
      default:
        return new Response(`no control at ${url.pathname}`, { status: 404 });
    }
  };

  return async (request) => {
    const url = new URL(request.url);
    if (url.origin === SCRIPT_HOST) return control(url, await request.text());

    const step = stepOf(request.method, url);
    const auth = request.headers.get('authorization');
    const name = auth?.startsWith('Key ') ? auth.slice(4) : (url.pathname.split('/')[1] ?? '');
    const state = stateOf(name);
    const raw = step === 'upload' ? undefined : await request.text();
    const bytes = step === 'upload' ? (await request.arrayBuffer()).byteLength : undefined;
    state.requests.push({
      at: Date.now(),
      step,
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      body: raw === undefined ? undefined : parse(raw),
      ...(bytes === undefined ? {} : { bytes }),
    });
    const { scenario } = state;
    if (scenario.failAt?.includes(step)) return CUT;

    switch (step) {
      case 'initiate': {
        state.uploads += 1;
        const n = String(state.uploads);
        return Response.json({
          upload_url: `https://storage.example/${name}/${n}`,
          file_url: `https://v3.fal.media/files/${name}/${n}.png`,
        });
      }
      case 'upload':
        return new Response(null, { status: 200 });
      case 'sign':
        return Response.json({
          signed_url: `${url.searchParams.get('url') ?? ''}?signature=${String(state.requests.length)}`,
        });
      case 'submit': {
        const id = `${name}-${String(state.jobs.size + 1)}`;
        state.jobs.set(id, Date.now() + (scenario.readyMs ?? 0));
        const responseUrl = `https://queue.fal.run/openai/gpt-image-2.5/requests/${id}`;
        return Response.json({
          request_id: id,
          response_url: responseUrl,
          status_url: `${responseUrl}/status`,
          cancel_url: `${responseUrl}/cancel`,
        });
      }
      case 'status': {
        const id = url.pathname.split('/').at(-2) ?? '';
        const ready = state.jobs.get(id);
        if (ready === undefined) return Response.json({ status: 'NOT_FOUND' }, { status: 404 });
        return Response.json({ status: Date.now() >= ready ? 'COMPLETED' : 'IN_QUEUE' });
      }
      case 'result':
        return Response.json(
          {
            images: [
              {
                url: `https://files.example/${name}/out.png`,
                content_type: 'image/png',
                width: 2,
                height: 2,
              },
            ],
          },
          { headers: { 'x-fal-billable-units': '1' } },
        );
      case 'pricing':
        return Response.json({
          prices: [
            {
              endpoint_id: url.searchParams.get('endpoint_id'),
              unit_price: UNIT_PRICE,
              currency: 'USD',
            },
          ],
        });
      case 'download': {
        const png = new Uint8Array(OUTPUT_PNG);
        if (scenario.downloadStalls !== true) return new Response(png);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(png.subarray(0, 4));
            },
          }),
        );
      }
      case 'chat': {
        const messages = (parse(raw ?? '') as { messages?: { role: string }[] }).messages ?? [];
        const results = messages.filter((message) => message.role === 'tool').length;
        const headers = { 'content-type': 'text/event-stream' };
        if (results === 0)
          return new Response(calling('write', { path: 'note.txt', content: NOTE }, 'call_1'), {
            headers,
          });
        if (results === 1) {
          await delay(scenario.chatHoldMs ?? 0);
          return new Response(calling('read', { path: 'note.txt' }, 'call_2'), { headers });
        }
        return new Response(answering('noted'), { headers });
      }
      default:
        return new Response(`fal-script has no answer for ${request.method} ${request.url}`, {
          status: 500,
        });
    }
  };
}

/**
 * A Node request as a fetch `Request`. Miniflare passes the path and the `host` header; every address the Worker
 * calls here is `https:`.
 */
async function requestOf(req: IncomingMessage): Promise<Request> {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (name.startsWith('mf-') || name === 'host' || value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const method = req.method ?? 'GET';
  const url = new URL(req.url ?? '/', `https://${req.headers.host ?? ''}`);
  return new Request(url, {
    method,
    headers,
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: Buffer.concat(chunks) }),
  });
}

export function falScript(): { node: (req: IncomingMessage, res: ServerResponse) => void } {
  const answer = script();
  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const response = await answer(await requestOf(req));
    if (response === CUT) {
      req.socket.destroy();
      return;
    }
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (response.body === null) {
      res.end();
      return;
    }
    const body = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
    // The Worker may leave a reply it gave up on: the stalled download, the held chat.
    res.on('close', () => body.destroy());
    body.on('error', () => res.destroy());
    body.pipe(res);
  };
  return {
    node(req, res) {
      serve(req, res).catch((error: unknown) => {
        res.writeHead(500);
        res.end(error instanceof Error ? error.message : String(error));
      });
    },
  };
}
