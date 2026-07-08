/**
 * Types for packages/openapi/config.yaml — the component graph config.
 */

/** API block present when a component produces an API. */
export interface ApiBlock {
  /** Spec filename under packages/openapi/ (e.g. "server.yaml"). */
  openapi: string;
  /** Layer prefix — prepended to paths by the client runtime (must start with /). */
  prefix: string;
}

/**
 * Orval client flavour generated for a consumer's `calls` edges.
 *
 * - `fetch` (default) — plain fetch functions + a `customInstance` mutator.
 * - `react-query` — TanStack Query hooks over the same mutator; opt-in for
 *   client apps (mobile) that want caching / dedup / retry from the generator.
 */
export type ClientMode = "fetch" | "react-query";

/** A single component in the graph. */
export interface ComponentConfig {
  /** Canonical component identifier, referenced by calls. */
  name: string;
  /** Service root relative to repo root. */
  path: string;
  /** Present only if the component produces an API. */
  api?: ApiBlock;
  /** Component names whose APIs this component consumes. */
  calls?: string[];
  /**
   * Orval client flavour for THIS component's generated `calls` clients.
   * Omitted → `fetch` (the historical default; frontend/worker rely on it).
   */
  clientMode?: ClientMode;
}

/** Root structure of config.yaml. */
export interface Config {
  components: ComponentConfig[];
}
