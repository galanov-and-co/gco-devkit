// Pi's models for one run: a custom provider with id `openrouter`, so Pi applies its OpenRouter handling, on
// the endpoint the core handed over, every model on `openai-completions`. The key reaches a request only through
// `auth.apiKey.resolve`: as `Authorization: <scheme> <key>`, never a stored setting. The catalog is Pi's
// OpenRouter model data; no provider factory from `pi-ai/providers/*` is imported, since each pulls in Pi's OAuth
// loader. Requests go out through the `fetch` the adapter was built with, or the platform's, and always through
// `vouched`: the SDK Pi sends with reads the host's environment, which can name any header, so a request leaves with
// four headers alone, each with a value the package set or checked against the request's own, and the headers the
// provider's declaration fixes for its endpoint.
//
// What a request cost is settled here too: the provider's own figure when a raw chunk of its
// stream states one, else an estimate at the provider's prices, put on the final message's `usage.cost` before Pi
// records it, with the package's record saying which (attempt.ts).
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Model,
  ProviderStreams,
} from '@earendil-works/pi-ai';
import { lazyApi } from '@earendil-works/pi-ai/api/lazy';
import * as completions from '@earendil-works/pi-ai/api/openai-completions';
import { createModels, createProvider, type MutableModels } from '@earendil-works/pi-ai/models';
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
import {
  type Access,
  AgentError,
  defaults,
  heldFetch,
  type JsonSchema,
  neverSent,
  type TokenPrice,
} from '@galanov-and-co/agent/harness';

import { sendPictures, writeRecord, type AttemptCost, type AttemptRecord } from './attempt.js';
import { sha256Hex } from './sha256.js';
import { inputTokens } from './tokens.js';

/** The provider id Pi keys its OpenRouter handling on. */
export const PROVIDER_ID = 'openrouter';

type ChatModel = Model<Api>;

/** What the wrapper reads of a request's options: its own header values, its signal and Pi's payload hook. */
interface SentOptions {
  readonly headers?: Record<string, string | null> | undefined;
  readonly sessionId?: string | undefined;
  readonly cacheRetention?: 'none' | 'short' | 'long' | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onPayload?: ((payload: unknown, model: ChatModel) => unknown) | undefined;
  readonly onProviderStreamEvent?: ((event: unknown, model: ChatModel) => unknown) | undefined;
}

type ApiKeyAccess = Extract<Access, { kind: 'apiKey' }>;

/** What one request leaves for its final message. */
interface Attempt {
  failure?: AttemptRecord['failure'];
  /** Whether the request left: false until `fetch` is called, and again after a connection that was never made. */
  sent: boolean;
  /** The provider's own figure for the request, in USD: the last `usage.cost` a raw chunk of its stream carried. */
  stated?: number;
  /** The input tokens of the request as built (tokens.ts); undefined when they cannot be counted. */
  tokens?: number | undefined;
}

export interface PiModelRef {
  readonly provider: string;
  readonly modelId: string;
}

export interface PiModels {
  readonly models: MutableModels;
  /**
   * Registers the provider from this start's access, with the session's model: a clone carrying `response_format`
   * when the session has an `output` schema, since `pi-durable` has no per-request sampling option. The
   * format is the generation's alone: `models.completeSimple`, which Pi calls for a compaction's summary and for
   * nothing else, sends the clone without it.
   */
  register(access: Access, model: string, output?: JsonSchema): PiModelRef;
}

const catalog: readonly ChatModel[] = Object.values(OPENROUTER_MODELS);

/** A model the catalog lacks: the endpoint answers for it, and nothing is priced. */
const unlisted = (id: string): ChatModel => ({
  type: 'chat',
  id,
  name: id,
  api: 'openai-completions',
  provider: PROVIDER_ID,
  baseUrl: '',
  reasoning: false,
  input: ['text', 'image'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 16_384,
});

/** The id of a model's clone for one `output` schema: the same schema gives the same id, so a resume finds it. */
export const outputModelId = (model: string, output: JsonSchema): string =>
  `${model}#output-${sha256Hex(JSON.stringify(output)).slice(0, 12)}`;

/**
 * The headers a request to the endpoint carries from the package, and no other. The OpenAI SDK under `pi-ai` adds
 * more from the host: the organization, the project and any custom header its environment names
 * (`OPENAI_CUSTOM_HEADERS`, which can name these four too), and the OS, architecture and runtime (`x-stainless-*`);
 * Pi's own `user-agent` names the OS, its release and the architecture. None is the caller's to send: the key and the
 * endpoint come in code. The platform's `fetch` then adds its own, which name the runtime and nothing of the
 * host: on Node, `user-agent: node`, `accept-language`, `accept-encoding`, `sec-fetch-mode`, `connection`,
 * `content-length` and `host`.
 */
export const SENT_HEADERS = ['accept', 'authorization', 'content-type', 'x-session-id'];

/** What every request accepts and what its body is: the values the SDK sends by itself. */
const JSON_TYPE = 'application/json';

/** The two values of a request that are its own: what Pi resolved and made for it. */
export interface Vouched {
  /** The `Authorization` the provider's `resolve` gave this request. */
  readonly authorization?: string | undefined;
  /** The conversation's provider session id, Pi's prompt-cache affinity on an OpenRouter endpoint. */
  readonly sessionId?: string | undefined;
  /** The headers the provider's declaration fixes for its endpoint, sent as declared whatever the request held. */
  readonly fixed?: Readonly<Record<string, string>> | undefined;
}

/**
 * `inner`, handed each request with the `SENT_HEADERS` alone, each with a value the package vouches for: a name on
 * the list is not enough, since the host's environment can name it. `accept` is set here. The other three go out
 * only as the request's own values: `content-type` as JSON, `authorization` as resolved, and `x-session-id` as the
 * provider session id Pi made for the conversation, which is not the session's id. Pi sends it with a generation
 * request and not with a compaction's summary call. Beside them go the `fixed` headers, by the provider's
 * declaration and at its values: the request's own value under such a name is dropped.
 */
export function vouched(inner: typeof fetch, own: Vouched): typeof fetch {
  return (input, init) => {
    const from = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const headers = new Headers({ accept: JSON_TYPE });
    const carried = (name: string, value: string | undefined): void => {
      if (value !== undefined && from.get(name) === value) headers.set(name, value);
    };
    carried('content-type', JSON_TYPE);
    carried('authorization', own.authorization);
    carried('x-session-id', own.sessionId);
    for (const [name, value] of Object.entries(own.fixed ?? {})) headers.set(name, value);
    return inner(input, { ...init, headers });
  };
}

const perToken = (usdPerMillion: number): number => usdPerMillion / 1_000_000;

/** What `usage`'s tokens cost at `price`, part by part; undefined when it holds cache tokens the price has no rate for. */
function priced(
  usage: AssistantMessage['usage'],
  price: TokenPrice,
): Omit<AssistantMessage['usage']['cost'], 'total'> | undefined {
  if (usage.cacheRead > 0 && price.cacheRead === undefined) return undefined;
  if (usage.cacheWrite > 0 && price.cacheWrite === undefined) return undefined;
  return {
    input: usage.input * perToken(price.input),
    output: usage.output * perToken(price.output),
    cacheRead: usage.cacheRead * perToken(price.cacheRead ?? 0),
    cacheWrite: usage.cacheWrite * perToken(price.cacheWrite ?? 0),
  };
}

/**
 * What the request cost, written to the final message's `usage.cost` in place of Pi's catalog figure, and the
 * package's record of the request (attempt.ts). A request that never left costs nothing and records no cost. One
 * the provider stated a figure for is `reported` at it. Any other is `estimated` at `price`: from the tokens the
 * provider counted, or, for one that failed before it counted any, from the input tokens of the request as built,
 * its output taken as zero. With no price, or no count, it is `unknown` and its total 0.
 */
function settle(message: AssistantMessage, attempt: Attempt, price: TokenPrice | undefined): void {
  const { usage } = message;
  const counted = usage.input + usage.output + usage.cacheRead + usage.cacheWrite > 0;
  let parts = price === undefined ? undefined : priced(usage, price);
  if (!counted && message.stopReason !== 'stop' && message.stopReason !== 'toolUse')
    parts =
      price === undefined || attempt.tokens === undefined
        ? undefined
        : {
            input: attempt.tokens * perToken(price.input),
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
          };
  const estimate =
    parts === undefined
      ? undefined
      : parts.input + parts.output + parts.cacheRead + parts.cacheWrite;
  let cost: AttemptCost | undefined;
  if (!attempt.sent) cost = undefined;
  else if (attempt.stated !== undefined) cost = { source: 'reported', usd: attempt.stated };
  else if (estimate !== undefined) cost = { source: 'estimated', usd: estimate };
  else cost = { source: 'unknown' };
  usage.cost = {
    ...(parts ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
    total: cost === undefined || cost.source === 'unknown' ? 0 : cost.usd,
  };
  writeRecord(message, {
    ...(attempt.failure === undefined ? {} : { failure: attempt.failure }),
    ...(cost === undefined ? {} : { cost }),
  });
}

/** The final message of a request whose stream the wrapper could not carry to its end: an error, with no tokens. */
const broken = (model: ChatModel, thrown: unknown): AssistantMessage => ({
  role: 'assistant',
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: 'error',
  errorMessage: thrown instanceof Error ? thrown.message : String(thrown),
  timestamp: Date.now(),
});

/** The sentence of a request ended at the first-byte bound. */
const noFirstByte = (boundMs: number): string =>
  `the model request got no first byte in ${String(boundMs / 1000)} s`;

/**
 * Pi's models over `fetchImpl`, or the platform's `fetch`. A request with no response status within `firstByteMs`
 * is ended, and recorded `transient`.
 */
export function createPiModels(
  fetchImpl?: typeof fetch,
  firstByteMs: number = defaults.firstByteMs,
): PiModels {
  // The platform's `fetch` is looked up at each request, as the SDK would have. A request ended before its reply is
  // held to that reply (the core’s src/held-fetch.ts).
  const platform: typeof fetch = heldFetch(
    fetchImpl ?? ((input, init) => globalThis.fetch(input, init)),
    defaults.abortHoldMs,
  );
  /** The access the provider was last registered with: its pictures' flow, its endpoint's headers and prices. */
  let access: ApiKeyAccess | undefined;
  /**
   * The options Pi hands a request, with the `fetch` that lets out that request's own header values alone, and its
   * pictures sent as the request carries them (attempt.ts), after any `onPayload` of the caller's. What the request
   * was is kept on `attempt` for its cost: its input tokens as built, whether it left, and the provider's figure.
   */
  const through = <Options extends SentOptions>(
    options: Options | undefined,
    attempt: Attempt,
  ) => ({
    ...options,
    onPayload: async (payload: unknown, model: ChatModel): Promise<unknown> => {
      const params = (await options?.onPayload?.(payload, model)) ?? payload;
      try {
        const pictures = await sendPictures(params, {
          link: access?.link,
          signal: options?.signal,
        });
        attempt.tokens = inputTokens(params, pictures);
      } catch (thrown) {
        attempt.failure =
          thrown instanceof AgentError
            ? {
                kind: thrown.kind,
                message: thrown.message,
                ...(thrown.reason === undefined ? {} : { reason: thrown.reason }),
              }
            : {
                kind: 'unknown',
                message: thrown instanceof Error ? thrown.message : String(thrown),
              };
        throw thrown;
      }
      return params;
    },
    onProviderStreamEvent: async (event: unknown, model: ChatModel): Promise<void> => {
      await options?.onProviderStreamEvent?.(event, model);
      const stated = (event as { usage?: { cost?: unknown } | null } | null)?.usage?.cost;
      if (typeof stated === 'number' && Number.isFinite(stated) && stated >= 0)
        attempt.stated = stated;
    },
    fetch: leaving(attempt, {
      fixed: access?.endpoint.headers,
      authorization:
        Object.entries(options?.headers ?? {}).find(
          ([name]) => name.toLowerCase() === 'authorization',
        )?.[1] ?? undefined,
      // `pi-ai`'s own condition (`dist/api/openai-completions.js` l.123-125 and l.482-491): the id goes out with
      // a prompt cache only, and the retention resolves to `none` from the option alone, never from the environment.
      // A compaction's summary call is sent that way, with the id in its options all the same.
      sessionId: options?.cacheRetention === 'none' ? undefined : options?.sessionId,
    }),
  });
  /**
   * The request's `fetch`, noting on `attempt` that it left, but for a connection that was never made, and ending
   * it when no response has come within `firstByteMs`: the bound is on the response's status, and a response that
   * came is read for as long as it takes.
   */
  const leaving =
    (attempt: Attempt, own: Vouched): typeof fetch =>
    async (input, init) => {
      attempt.sent = true;
      const bound = new AbortController();
      const timer = setTimeout(() => {
        const failure = new AgentError('transient', noFirstByte(firstByteMs));
        attempt.failure = { kind: failure.kind, message: failure.message };
        bound.abort(failure);
      }, firstByteMs);
      const callers = init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const signal =
        callers === undefined || callers === null
          ? bound.signal
          : AbortSignal.any([callers, bound.signal]);
      try {
        return await vouched(platform, own)(input, { ...init, signal });
      } catch (thrown) {
        if (neverSent(thrown)) attempt.sent = false;
        throw thrown;
      } finally {
        clearTimeout(timer);
      }
    };
  const models = createModels();
  /** Every model registered beyond the catalog, by its registered id, with the id the endpoint knows it by. */
  const extra = new Map<string, { readonly model: ChatModel; readonly real: string }>();

  /** Each output clone as registered, without its `response_format`, by the clone's id. */
  const unformatted = new Map<string, ChatModel>();
  // A summary is prose: under the session's strict schema the endpoint would answer it with an object. Pi takes
  // the summary call's model and parameters from the conversation's, with no setting between them, so the format
  // comes off here, on the one entry Pi's compaction calls and its generation does not.
  const completeSimple = models.completeSimple.bind(models);
  models.completeSimple = (model, context, options) =>
    completeSimple(unformatted.get(model.id) ?? model, context, options);

  // `openAICompletionsApi()` loads this module with a dynamic `import()` at the first request. In `workerd`, a request
  // started in a second Durable Object while that load is pending resumes in the first object's I/O context, and its
  // first touch of its own abort signal throws (tests/workers/durable/concurrent.workers.test.ts). So the module is
  // imported with the package, and `lazyApi` keeps only its wrapper: a failure before the stream is an error event.
  const inner = lazyApi(() => Promise.resolve(completions));
  const sent = (model: ChatModel): ChatModel => {
    const real = extra.get(model.id)?.real;
    return real === undefined ? model : { ...model, id: real };
  };
  /**
   * One request: Pi's stream for it, re-emitted with the package's record put on the final message at
   * `done` or `error`, before anyone reads it. The stream always ends: a throw while Pi's is read, or while its
   * final message is settled, is the request's `error` event, of a cost that cannot be told when the request left.
   */
  const attempted = (model: ChatModel, send: (attempt: Attempt) => AssistantMessageEventStream) => {
    const attempt: Attempt = { sent: false };
    const price = access?.endpoint.prices?.[sent(model).id];
    const out = createAssistantMessageEventStream();
    void (async () => {
      try {
        for await (const event of send(attempt)) {
          if (event.type === 'done') settle(event.message, attempt, price);
          else if (event.type === 'error') settle(event.error, attempt, price);
          out.push(event);
        }
      } catch (thrown) {
        const error = broken(model, thrown);
        writeRecord(error, attempt.sent ? { cost: { source: 'unknown' } } : {});
        out.push({ type: 'error', reason: 'error', error });
      } finally {
        out.end();
      }
    })();
    return out;
  };
  const api: ProviderStreams = {
    stream: (model, context, options) =>
      attempted(model, (attempt) => inner.stream(sent(model), context, through(options, attempt))),
    streamSimple: (model, context, options) =>
      attempted(model, (attempt) =>
        inner.streamSimple(sent(model), context, through(options, attempt)),
      ),
  };

  return {
    models,
    register(given, model, output) {
      if (given.kind !== 'apiKey')
        throw new AgentError('invalid', 'pi takes an API key, never a subscription');
      const { apiKey, endpoint } = given;
      // The OpenAI SDK sends to its own host when it is handed an empty base URL: the key goes nowhere but the
      // endpoint the core named.
      if (!/^https?:\/\/[^/\s]/i.test(endpoint.baseUrl) || !URL.canParse(endpoint.baseUrl))
        throw new AgentError(
          'invalid',
          'pi: the endpoint’s base URL must be an absolute http(s) URL',
        );
      const listed = catalog.find((entry) => entry.id === model);
      const base = listed ?? unlisted(model);
      if (listed === undefined) extra.set(model, { model: base, real: model });
      let modelId = model;
      if (output !== undefined) {
        modelId = outputModelId(model, output);
        extra.set(modelId, {
          real: model,
          model: {
            ...base,
            id: modelId,
            samplingParams: {
              ...base.samplingParams,
              response_format: {
                type: 'json_schema',
                json_schema: { name: 'output', schema: output, strict: true },
              },
            },
          },
        });
      }
      const onEndpoint = (entry: ChatModel): ChatModel => ({
        ...entry,
        api: 'openai-completions',
        provider: PROVIDER_ID,
        baseUrl: endpoint.baseUrl,
      });
      if (output !== undefined) unformatted.set(modelId, onEndpoint({ ...base, id: modelId }));
      access = given;
      models.setProvider(
        createProvider({
          id: PROVIDER_ID,
          baseUrl: endpoint.baseUrl,
          auth: {
            apiKey: {
              name: given.provider,
              resolve: () =>
                Promise.resolve({
                  auth: {
                    apiKey,
                    headers: { Authorization: `${endpoint.authScheme} ${apiKey}` },
                  },
                }),
            },
          },
          models: [...catalog, ...[...extra.values()].map((entry) => entry.model)].map(onEndpoint),
          api,
        }),
      );
      return { provider: PROVIDER_ID, modelId };
    },
  };
}
