/**
 * `createClient` runtime — the Orval mutator factory for generated HTTP clients.
 *
 * Exported via the `@packages/openapi-toolkit/client` subpath.
 * Each call returns an isolated instance with no shared global state.
 *
 * Usage in generated client.ts:
 * ```ts
 * import { createClient } from "@packages/openapi-toolkit/client";
 * const client = createClient("/api", { httpErrors: "return" });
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
   * Set the base URL to this origin followed by the client's own prefix. Takes `scheme://host[:port]` over http or
   * https; trailing slashes are dropped, and an uppercase scheme or host is accepted and comes out lowercased.
   * Refused: another scheme, credentials, a path, a query or fragment (even an empty one), surrounding whitespace,
   * and anything else the URL parser rejects or rewrites, such as a backslash path, a default port, a non-ASCII host
   * or a numeric shorthand. `parseOrigin` is the same check.
   */
  origin?: string;
  /** Interceptors applied in order before every fetch. */
  interceptors?: Interceptor[];
}

/**
 * What a non-2xx response does. Required, so a client.ts generated before this option existed fails to compile rather
 * than silently changing behaviour.
 * - `return`: resolve with `{ data, status, headers }`, the union fetch-mode clients are typed with.
 * - `reject`: reject with {@link ApiError}. TanStack Query enters its error state, retries and runs `onError` only on a
 *   rejection, so react-query-mode clients use this.
 */
export type HttpErrorMode = 'return' | 'reject';

/** A non-2xx response in `reject` mode. `data` is the parsed JSON body, or `undefined` when it is empty or not JSON. */
export class ApiError<TData = unknown> extends Error {
  readonly status: number;
  readonly data: TData | undefined;
  readonly headers: Headers;

  constructor(response: Response, data: TData | undefined) {
    super(
      `HTTP ${response.status}: ${response.statusText}` +
        (data !== undefined ? ` — ${JSON.stringify(data)}` : ''),
    );
    this.name = 'ApiError';
    this.status = response.status;
    this.data = data;
    this.headers = response.headers;
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * The check `configure({ origin })` runs: returns the origin as the URL parser serialises it, lowercased, and throws
 * on anything `ClientOptions.origin` refuses. The `openapi-check-origin` bin runs it from a shell.
 */
export function parseOrigin(input: string): string {
  const refuse = (): never => {
    throw new Error(
      `configure({ origin }) takes scheme://host[:port] over http or https, with no credentials, path, query, ` +
        `fragment or whitespace, or a form the URL parser rewrites, such as a default port, a non-ASCII host or a ` +
        `numeric shorthand: ${input}`,
    );
  };
  const trimmed = input.replace(/\/+$/, '');
  if (input.trim() !== input) refuse();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return refuse();
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse();
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') refuse();
  if (url.pathname !== '/' || url.origin.toLowerCase() !== trimmed.toLowerCase()) refuse();
  return url.origin;
}

function parseJsonOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * Create an isolated fetch-based HTTP client instance.
 *
 * @param defaultBaseUrl - The default base URL (e.g. `"/api"`).
 *   Typically the `api.prefix` of the called component.
 * @param mode - `httpErrors` picks what a non-2xx response does; see {@link HttpErrorMode}.
 * @returns `{ customInstance, configure }` — the mutator function and a
 *   runtime configuration setter.
 */
export function createClient(
  defaultBaseUrl: string,
  mode: { httpErrors: HttpErrorMode },
): {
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
      baseUrl = parseOrigin(options.origin) + '/' + defaultBaseUrl.replace(/^\/+/, '');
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
   * @returns Discriminated-union response wrapper: { data: T, status, headers }. In `return` mode that covers every
   *   HTTP response: on a non-2xx whose body is empty or not JSON, `data` is `undefined` whatever the generated type
   *   says, so read an error body with optional chaining (`r.data?.code`), and only a transport failure rejects. In
   *   `reject` mode a non-2xx rejects with {@link ApiError}.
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

    if (!response.ok && mode.httpErrors === 'reject') {
      // The status arrived, so a body that fails while reading is still this HTTP error rather than a transport one.
      const text = await response.text().catch(() => '');
      throw new ApiError(response, parseJsonOrUndefined(text) ?? undefined);
    }

    if (!response.ok) {
      // An error response is a value of the generated union, not a rejection. Only a transport failure rejects, and
      // that includes a body that fails partway through, so the read stays outside the parse guard.
      const text = await response.text();
      return {
        data: parseJsonOrUndefined(text) ?? undefined,
        status: response.status,
        headers: response.headers,
      } as T;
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
