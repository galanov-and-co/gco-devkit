// Pi's models for one run (D22): a custom provider with id `openrouter`, so Pi applies its OpenRouter handling, on
// the endpoint the core handed over, every model on `openai-completions`. The key reaches a request only through
// `auth.apiKey.resolve` (D15): as `Authorization: <scheme> <key>`, never a stored setting. The catalog is Pi's
// OpenRouter model data; no provider factory from `pi-ai/providers/*` is imported, since each pulls in Pi's OAuth
// loader (W5). Requests go out through the `fetch` the adapter was built with, or the platform's, and always through
// `allowlisted`: the SDK Pi sends with reads the host's environment, and none of it reaches the endpoint.
import type { Api, Model, ProviderStreams } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { createModels, createProvider, type MutableModels } from '@earendil-works/pi-ai/models';
import { OPENROUTER_MODELS } from '@earendil-works/pi-ai/providers/openrouter.models';
import { createHash } from 'node:crypto';

import type { Access, JsonSchema } from '../../contracts.js';
import { AgentError } from '../../errors.js';

/** The provider id Pi keys its OpenRouter handling on (D22). */
export const PROVIDER_ID = 'openrouter';

type ChatModel = Model<Api>;

export interface PiModelRef {
  readonly provider: string;
  readonly modelId: string;
  /** False for a model Pi's catalog does not price: its cost is unknown (D17). */
  readonly priced: boolean;
}

export interface PiModels {
  readonly models: MutableModels;
  /**
   * Registers the provider from this start's access, with the session's model: a clone carrying `response_format`
   * when the session has an `output` schema (D12), since `pi-durable` has no per-request sampling option.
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
  `${model}#output-${createHash('sha256').update(JSON.stringify(output)).digest('hex').slice(0, 12)}`;

/**
 * The headers the package forwards on a request to the endpoint, and no other. The OpenAI SDK under `pi-ai` adds
 * more from the host: the organization, the project and any custom header its environment names, and the OS,
 * architecture and runtime (`x-stainless-*`); Pi's own `user-agent` names the OS, its release and the architecture.
 * None is the caller's to send: the key and the endpoint come in code (D15). `x-session-id` is Pi's own conversation
 * id, its prompt-cache affinity on an OpenRouter endpoint. The platform's `fetch` then adds its own, which name the
 * runtime and nothing of the host: on Node, `user-agent: node`, `accept-language`, `accept-encoding`,
 * `sec-fetch-mode`, `connection`, `content-length` and `host`.
 */
export const SENT_HEADERS = ['accept', 'authorization', 'content-type', 'x-session-id'];

/** `inner`, handed each request with the `SENT_HEADERS` it carried and no other. */
export function allowlisted(inner: typeof fetch): typeof fetch {
  return (input, init) => {
    const from = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    const headers = new Headers();
    for (const name of SENT_HEADERS) {
      const value = from.get(name);
      if (value !== null) headers.set(name, value);
    }
    return inner(input, { ...init, headers });
  };
}

export function createPiModels(fetchImpl?: typeof fetch): PiModels {
  // The platform's `fetch` is looked up at each request, as the SDK would have.
  const send = allowlisted(fetchImpl ?? ((input, init) => globalThis.fetch(input, init)));
  const models = createModels();
  /** Every model registered beyond the catalog, by its registered id, with the id the endpoint knows it by. */
  const extra = new Map<string, { readonly model: ChatModel; readonly real: string }>();

  const inner = openAICompletionsApi();
  const sent = (model: ChatModel): ChatModel => {
    const real = extra.get(model.id)?.real;
    return real === undefined ? model : { ...model, id: real };
  };
  const api: ProviderStreams = {
    stream: (model, context, options) =>
      inner.stream(sent(model), context, { ...options, fetch: send }),
    streamSimple: (model, context, options) =>
      inner.streamSimple(sent(model), context, { ...options, fetch: send }),
  };

  return {
    models,
    register(access, model, output) {
      if (access.kind !== 'apiKey')
        throw new AgentError('invalid', 'pi takes an API key, never a subscription');
      const { apiKey, endpoint } = access;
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
      models.setProvider(
        createProvider({
          id: PROVIDER_ID,
          baseUrl: endpoint.baseUrl,
          auth: {
            apiKey: {
              name: access.provider,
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
      return { provider: PROVIDER_ID, modelId, priced: listed !== undefined };
    },
  };
}
