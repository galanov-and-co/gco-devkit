import { LOCALE_COOKIE_NAME } from './locale-preference.ts';
import { negotiateLocale } from './negotiate-locale.ts';

export interface RouterEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface LocaleRouterOptions {
  locales: readonly string[];
  defaultLocale: string;
  /** Exact component root, always leading- and trailing-slashed. */
  componentRoot: string;
}

/** Read one named value from the request's Cookie header without Worker ambient types. */
export function cookieValue(header: string | null, name: string): string | undefined {
  if (header === null) return undefined;

  for (const part of header.split(';')) {
    const [rawName, ...rawValue] = part.trim().split('=');
    if (rawName !== name) continue;
    try {
      return decodeURIComponent(rawValue.join('='));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Match only this frontend's root, accepting the no-slash multi-frontend spelling. */
export function isComponentRoot(pathname: string, componentRoot: string): boolean {
  if (componentRoot === '/') return pathname === '/';
  const withoutTrailingSlash = componentRoot.replace(/\/$/, '');
  return pathname === componentRoot || pathname === withoutTrailingSlash;
}

export function localeRedirect(
  request: Request,
  options: LocaleRouterOptions,
): Response | undefined {
  const url = new URL(request.url);
  if (!isComponentRoot(url.pathname, options.componentRoot)) return undefined;

  const locale = negotiateLocale({
    cookie: cookieValue(request.headers.get('Cookie'), LOCALE_COOKIE_NAME),
    header: request.headers.get('Accept-Language'),
    locales: options.locales,
    defaultLocale: options.defaultLocale,
  });

  return new Response(null, {
    status: 302,
    headers: {
      Location: new URL(`${options.componentRoot}${locale}/`, url.origin).toString(),
      'Cache-Control': 'no-store',
      Vary: 'Accept-Language, Cookie',
    },
  });
}

/**
 * Astro's SSR fallback rewrite can carry status 302 while returning the
 * fallback page body with no Location header. A rewrite is not a redirect;
 * normalize only that impossible redirect shape and preserve real redirects.
 */
export function normalizeFallbackRewriteResponse(response: Response): Response {
  if (response.status !== 302 || response.headers.has('Location')) return response;
  return new Response(response.body, {
    status: 200,
    statusText: 'OK',
    headers: response.headers,
  });
}

/** Create a Worker fetch handler; every non-root path delegates to free asset serving. */
export function createLocaleRouter(options: LocaleRouterOptions) {
  return {
    async fetch(request: Request, env: RouterEnv): Promise<Response> {
      return localeRedirect(request, options) ?? env.ASSETS.fetch(request);
    },
  };
}
