/**
 * `createClient` runtime — the Orval mutator factory for generated HTTP clients.
 *
 * Exported via the `@packages/openapi-toolkit/client` subpath.
 * Each call returns an isolated instance with no shared global state.
 *
 * Usage in generated client.ts:
 * ```ts
 * import { createClient } from "@packages/openapi-toolkit/client";
 * const client = createClient("/api");
 * export const { customInstance, configure } = client;
 * ```
 *
 * Usage in consuming code:
 * ```ts
 * import { configure } from "./src/generated/clients/backend-api/client.js";
 * configure({ origin: "https://example.com", interceptors: [authInterceptor] });
 * ```
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * An interceptor is an async function that receives a Request and returns a
 * (possibly modified) Request. Interceptors execute in order before each fetch.
 */
export type Interceptor = (request: Request) => Promise<Request> | Request;

/** Runtime configuration options accepted by `configure()`. */
export interface ClientOptions {
  /** Replace the base URL, the client's prefix included. */
  baseUrl?: string;
  /**
   * Set the base URL to this origin followed by the client's own prefix. Takes `scheme://host[:port]`; trailing
   * slashes are dropped, and a path, query or fragment is refused.
   */
  origin?: string;
  /** Interceptors applied in order before every fetch. */
  interceptors?: Interceptor[];
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create an isolated fetch-based HTTP client instance.
 *
 * @param defaultBaseUrl - The default base URL (e.g. `"/api"`).
 *   Typically the `api.prefix` of the called component.
 * @returns `{ customInstance, configure }` — the mutator function and a
 *   runtime configuration setter.
 */
export function createClient(defaultBaseUrl: string): {
  customInstance: <T>(url: string, options?: RequestInit) => Promise<T>;
  configure: (options: ClientOptions) => void;
} {
  // Isolated mutable state — no shared globals between instances.
  let baseUrl: string = defaultBaseUrl;
  let interceptors: Interceptor[] = [];

  /**
   * Runtime reconfiguration. Safe to call multiple times; each call merges
   * the provided options onto the current state.
   */
  function configure(options: ClientOptions): void {
    if (options.baseUrl !== undefined && options.origin !== undefined) {
      throw new Error('configure() takes baseUrl or origin, not both');
    }
    if (options.baseUrl !== undefined) {
      baseUrl = options.baseUrl;
    }
    if (options.origin !== undefined) {
      const origin = options.origin.replace(/\/+$/, '');
      if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+$/.test(origin)) {
        throw new Error(
          `configure({ origin }) takes scheme://host[:port], with no path, query or fragment: ${options.origin}`,
        );
      }
      baseUrl = origin + '/' + defaultBaseUrl.replace(/^\/+/, '');
    }
    if (options.interceptors !== undefined) {
      interceptors = options.interceptors;
    }
  }

  /**
   * Orval fetch mutator function. Called by generated code for every API request.
   *
   * Orval's fetch client calls this as: customInstance<T>(url, options?)
   *
   * @param url     - The path (e.g. "/health"). Prepended with the instance's baseUrl.
   * @param options - Optional RequestInit (method, headers, body, signal, etc.).
   * @returns Discriminated-union response wrapper: { data: T, status, headers }.
   */
  async function customInstance<T>(url: string, options?: RequestInit): Promise<T> {
    const fullUrl = baseUrl.replace(/\/$/, '') + '/' + url.replace(/^\//, '');

    let response: Response;

    if (interceptors.length > 0) {
      // Build a Request object so interceptors can inspect and modify it.
      // Requires an absolute URL — callers that use interceptors must set an
      // absolute baseUrl (e.g. "http://localhost/api").
      let request = new Request(fullUrl, options);
      for (const interceptor of interceptors) {
        request = await interceptor(request);
      }
      response = await fetch(request);
    } else {
      // No interceptors: call fetch() with the string URL directly.
      // This works with relative URLs in both browser and Workers environments.
      response = await fetch(fullUrl, options);
    }

    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      throw new Error(
        `HTTP ${response.status}: ${response.statusText}` +
          (body !== null ? ` — ${JSON.stringify(body)}` : ''),
      );
    }

    if (response.status === 204 || response.headers.get('content-length') === '0') {
      return {
        data: undefined,
        status: response.status,
        headers: response.headers,
      } as T;
    }

    const data: unknown = await response.json();
    return {
      data,
      status: response.status,
      headers: response.headers,
    } as T;
  }

  return { customInstance, configure };
}
