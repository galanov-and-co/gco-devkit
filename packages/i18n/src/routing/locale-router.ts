import { PSEUDO_LOCALES } from '../registry/languages.js';
import { match } from '../registry/match.js';
import { LOCALE_COOKIE_NAME } from './cookie.js';

/** The registry's pseudo-locales, lower-cased: a request for one is no request at all. */
const PSEUDO = new Set(PSEUDO_LOCALES.map((pseudo) => pseudo.code.toLowerCase()));

/** The bindings `createLocaleRouter`'s handler reads: the Worker's static assets. */
export interface RouterEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

export interface LocaleRouterOptions {
  /** The languages a reader can be sent to: the user-facing ones. */
  locales: readonly string[];
  /** Exact component root, always leading- and trailing-slashed. */
  componentRoot: string;
}

/** Read one named value from a `Cookie` header, percent-decoded; `undefined` when absent or malformed. */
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

/**
 * The tags of an `Accept-Language` header, most preferred first: by quality, then by position. A wildcard,
 * an empty range and a range with quality 0 or a malformed quality are dropped.
 */
export function acceptLanguageTags(header: string | null): string[] {
  if (header === null) return [];
  return header
    .split(',')
    .map((part, position) => {
      const [rawTag, ...parameters] = part.trim().split(';');
      const tag = rawTag?.trim() ?? '';
      const q = parameters.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const quality = q === undefined ? 1 : Number(q.slice(2));
      return { tag, quality, position };
    })
    .filter(({ tag, quality }) => tag !== '' && tag !== '*' && quality > 0 && quality <= 1)
    .sort((a, b) => b.quality - a.quality || a.position - b.position)
    .map(({ tag }) => tag);
}

/** Match only this frontend's root, accepting the no-slash multi-frontend spelling. */
export function isComponentRoot(pathname: string, componentRoot: string): boolean {
  if (componentRoot === '/') return pathname === '/';
  const withoutTrailingSlash = componentRoot.replace(/\/$/, '');
  return pathname === componentRoot || pathname === withoutTrailingSlash;
}

/**
 * The redirect from this frontend's root to a language, or `undefined` for any other path
 * (`portfolio/rules/i18n.md` §8). The stored choice comes first, then `Accept-Language`, through the
 * registry matcher over `locales`, the user-facing languages; `en` when nothing matches. A pseudo-locale is
 * dropped before matching, so `ar-XB` does not reach `ar` (`portfolio/rules/i18n.md` §3).
 */
export function localeRedirect(request: Request, options: LocaleRouterOptions): Response | undefined {
  const url = new URL(request.url);
  if (!isComponentRoot(url.pathname, options.componentRoot)) return undefined;

  const stored = cookieValue(request.headers.get('Cookie'), LOCALE_COOKIE_NAME);
  const requested = [
    ...(stored === undefined ? [] : [stored]),
    ...acceptLanguageTags(request.headers.get('Accept-Language')),
  ].filter((tag) => !PSEUDO.has(tag.toLowerCase()));
  const locale = match(requested, options.locales, { mode: 'production' });

  // The query string rides along: campaign and referral links land on the root.
  const target = new URL(`${options.componentRoot}${locale}/`, url.origin);
  target.search = url.search;

  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Cache-Control': 'no-store',
      Vary: 'Accept-Language, Cookie',
    },
  });
}

/** Create a Worker fetch handler; every non-root path delegates to asset serving. */
export function createLocaleRouter(options: LocaleRouterOptions): {
  fetch(request: Request, env: RouterEnv): Promise<Response>;
} {
  return {
    async fetch(request: Request, env: RouterEnv): Promise<Response> {
      return localeRedirect(request, options) ?? env.ASSETS.fetch(request);
    },
  };
}
