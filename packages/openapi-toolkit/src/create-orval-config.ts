import type { Options, OutputOptions } from "orval";

export interface CreateOrvalConfigOptions {
  /** Spec name, e.g. 'edge' or 'frontend'. Used as the config key. */
  specName: string;
  /**
   * Path to the bundled spec artifact, relative to the consuming config file.
   * E.g. '../../../packages/openapi/dist/edge.yaml'.
   */
  inputPath: string;
  /** Output target path relative to the config file location. */
  output: string;
  /** Orval output mode. */
  mode: "single" | "tags-split";
  /**
   * Orval client type. `react-query` emits TanStack Query hooks over the same
   * `customInstance` mutator as `fetch` — the mutator IS the HTTP layer, so no
   * `httpClient` is needed (orval routes hook requests through it).
   */
  client: "zod" | "fetch" | "react-query";
  /** Optional mutator for the fetch client. */
  mutator?: { path: string; name: string };
  /** Whether to generate MSW mock handlers alongside the client. */
  mock?: boolean;
  /**
   * Explicitly enables Zod schema generation for path params and request bodies via
   * `override.zod.generate: { param: true, body: true }`. Orval defaults these to `true`,
   * so this flag is primarily a signal of intent for the strict-gen pipeline.
   */
  generateParamAndBodySchemas?: boolean;
}

/**
 * Produce a full Orval config object from a minimal set of options.
 *
 * The returned object is suitable for direct use as `export default` in an
 * `orval.config.ts` file. The config key is `specName`.
 *
 * @example Workers API (zod / single)
 * ```ts
 * export default createOrvalConfig({
 *   specName: 'workers-edge',
 *   inputPath: '../../../packages/openapi/dist/edge.yaml',
 *   output: 'src/generated/orval/edge.zod.ts',
 *   mode: 'single',
 *   client: 'zod',
 * });
 * ```
 *
 * @example Client codegen (fetch / tags-split with mutator)
 * ```ts
 * export default createOrvalConfig({
 *   specName: 'backend-api',
 *   inputPath: '/abs/path/to/packages/openapi/dist/server.yaml',
 *   output: '/abs/path/to/caller/src/generated/clients/backend-api',
 *   mode: 'tags-split',
 *   client: 'fetch',
 *   mutator: { path: '/abs/path/to/caller/src/generated/clients/backend-api/client.ts', name: 'customInstance' },
 * });
 * ```
 */
export function createOrvalConfig(
  options: CreateOrvalConfigOptions,
): Record<string, Options> {
  const {
    specName,
    inputPath,
    output,
    mode,
    client,
    mutator,
    mock,
    generateParamAndBodySchemas,
  } = options;

  const overrideOptions: OutputOptions["override"] = {
    ...(mutator !== undefined
      ? { mutator: { path: mutator.path, name: mutator.name } }
      : {}),
    ...(generateParamAndBodySchemas === true
      ? { zod: { generate: { param: true, body: true } } }
      : {}),
  };

  const outputOptions: Options["output"] = {
    target: output,
    client,
    mode,
    ...(mock !== undefined ? { mock } : {}),
    ...(Object.keys(overrideOptions).length > 0
      ? { override: overrideOptions }
      : {}),
  };

  return {
    [specName]: {
      input: {
        target: inputPath,
      },
      output: outputOptions,
    },
  };
}
