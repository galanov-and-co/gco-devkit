// Pi's models for one run (D22): a custom provider with id `openrouter`, so Pi applies its OpenRouter handling, on
// the endpoint the core handed over, every model on `openai-completions`. The key reaches a request only through
// `auth.apiKey.resolve` (D15): as `Authorization: <scheme> <key>`, never a stored setting. The catalog is Pi's
// OpenRouter model data; no provider factory from `pi-ai/providers/*` is imported, since each pulls in Pi's OAuth
// loader (W5). Requests go out through the `fetch` the adapter was built with, when it was given one.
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

export function createPiModels(fetchImpl?: typeof fetch): PiModels {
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
      inner.stream(sent(model), context, fetchImpl ? { ...options, fetch: fetchImpl } : options),
    streamSimple: (model, context, options) =>
      inner.streamSimple(
        sent(model),
        context,
        fetchImpl ? { ...options, fetch: fetchImpl } : options,
      ),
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
