/**
 * The leak sweep's COMPANION — the surfaces that leave no artifact.
 *
 * `pnpm i18n:leak-sweep` grades `dist/`. Runtime locale negotiation writes
 * nothing to `dist/`: it is a redirect computed per request, in the deployed
 * Worker (static mode) or in the SSR middleware, so no artifact-level check can
 * ever see it. `portfolio/rules/i18n.md` §3 nevertheless bars the pseudo-locale from
 * `Accept-Language` and from a stored preference, and §8 makes a stored
 * preference PERMANENT — a pseudo-locale cookie accepted once is accepted
 * forever. This file is where that half is held.
 *
 * ## Both entry points, driven as the deployment drives them
 *
 * `negotiate-locale.ts` is a pure function taking a `locales` argument, so
 * unit-testing it proves nothing about which list its CALLERS pass, and the
 * callers are the whole point: `src/locale-router.ts` is the static Worker's,
 * `src/middleware.ts` is SSR's, and a deployment runs one of the two, never
 * both. Each is imported here exactly as its deployment imports it.
 *
 * ## Every negative is paired with a POSITIVE CONTROL in the same run
 *
 * "No pseudo redirect" is an absence assertion. It passes just as happily
 * against a router that threw, a middleware that returned nothing, or a header
 * that never arrived. So each entry point must also negotiate something real in
 * the same run — a market from `Accept-Language`, and a legitimate stored
 * preference — and a run that negotiated NOTHING fails instead of passing.
 *
 * ## It runs on every project, declaring or not
 *
 * The pseudo tag is fixed (`portfolio/rules/i18n.md` §1), so the probe below is
 * meaningful whether or not this project declares one: a project that declares
 * none must also never resolve the tag, and that is what these assertions say.
 * The two extra assertions at the end — the ones that need a declaration — state
 * their own precondition rather than being switched off by a no-op.
 */

import { describe, expect, it } from 'vitest';

import { COMPONENT_ROOT } from './component-root.ts';
import { LOCALE_COOKIE_NAME } from './locale-preference.ts';
import { DEFAULT_LOCALE, LOCALES, USER_FACING_LOCALES } from './locales.ts';
import router from '../locale-router.ts';

/** The fixed pseudo-locale tag, as a probe. Never derived from the declaration. */
const PSEUDO_TAG = 'en-XA';

const ORIGIN = 'https://example.com';
const env = { ASSETS: { fetch: (): Promise<Response> => Promise.resolve(new Response('asset')) } };

/**
 * THE TWO ENTRY POINTS NEGOTIATE AT DIFFERENT ADDRESSES HERE, AND THAT IS NOT A
 * TEST SMELL — it is the address each of them actually owns.
 *
 * Negotiation happens at the component ROOT only (`portfolio/rules/i18n.md` §8); every
 * other path is served as-is. The static Worker's root is the scaffolder-rendered
 * `COMPONENT_ROOT`, which is `/main/` on a project with more than one frontend.
 * The SSR middleware derives its own from `import.meta.env.BASE_URL`, which Vite
 * resolves to `/` under vitest whatever the project's configured base is.
 *
 * Hardcoding `/` for both is the defect this comment exists to prevent: on a
 * multi-frontend project the Worker request would miss the root, fall through to
 * asset serving, and return no `Location` at all — and every "does not resolve
 * the pseudo-locale" assertion below would pass on a response that negotiated
 * NOTHING. The positive controls are what turn that into a failure.
 */
const WORKER_ROOT = new URL(COMPONENT_ROOT, ORIGIN).toString();
const SSR_ROOT = `${ORIGIN}/`;

/**
 * The market this project's positive controls negotiate to.
 *
 * A non-default user-facing locale where there is one; otherwise the default,
 * which a single-locale project still redirects to. Either way the control is
 * non-vacuous: something has to come back.
 */
const MARKET = USER_FACING_LOCALES.find((locale) => locale !== DEFAULT_LOCALE) ?? DEFAULT_LOCALE;

/** The static Worker entry point, driven exactly as the deployment drives it. */
async function workerNegotiate(headers: Record<string, string>): Promise<string | null> {
  const response = await router.fetch(new Request(WORKER_ROOT, { headers }), env);
  return response.headers.get('Location');
}

/** The SSR entry point. A deployment runs ONE of the two, never both. */
async function ssrNegotiate(headers: Record<string, string>): Promise<string | null> {
  const { onRequest } = await import('../middleware.ts');
  const context = {
    isPrerendered: false,
    request: new Request(SSR_ROOT, { headers }),
    url: new URL(SSR_ROOT),
    originPathname: '/',
  };
  const handler = onRequest as unknown as (c: unknown, n: () => unknown) => Promise<Response>;
  const result = await handler(context, () => new Response('next'));
  return result.headers.get('Location');
}

const ENTRY_POINTS = [
  ['static Worker', workerNegotiate],
  ['SSR middleware', ssrNegotiate],
] as const;

describe.each(ENTRY_POINTS)('%s locale negotiation', (_label, negotiate) => {
  // POSITIVE CONTROLS FIRST, and they are not decoration. Every assertion below
  // them is an ABSENCE assertion, and an absence assertion passes just as
  // happily against a negotiator that never ran.
  it('POSITIVE CONTROL: still negotiates a market from Accept-Language', async () => {
    const location = await negotiate({ 'Accept-Language': MARKET });
    expect(location).not.toBeNull();
    expect(location).toContain(`/${MARKET}/`);
  });

  it('POSITIVE CONTROL: still honours a legitimate stored preference', async () => {
    const location = await negotiate({ Cookie: `${LOCALE_COOKIE_NAME}=${MARKET}` });
    expect(location).not.toBeNull();
    expect(location).toContain(`/${MARKET}/`);
  });

  it('does not resolve an explicit Accept-Language pseudo-locale', async () => {
    // The one header case that reaches the pseudo-locale on a conforming
    // project: an EXACT canonical match. Unlikely by accident, trivially
    // reachable on purpose, and it lands a reader on mangled bracketed copy on a
    // page that is `noindex` and therefore invisible to every SEO gate.
    const location = await negotiate({ 'Accept-Language': PSEUDO_TAG });
    expect(location).not.toBeNull();
    expect(location).not.toContain(PSEUDO_TAG);
  });

  it('does not honour a pseudo-locale cookie', async () => {
    // Sharper than the header: §8 makes a stored preference permanent.
    const location = await negotiate({ Cookie: `${LOCALE_COOKIE_NAME}=${PSEUDO_TAG}` });
    expect(location).not.toBeNull();
    expect(location).not.toContain(PSEUDO_TAG);
  });

  it('rejects the cookie even when a pseudo Accept-Language agrees with it', async () => {
    const location = await negotiate({
      Cookie: `${LOCALE_COOKIE_NAME}=${PSEUDO_TAG}`,
      'Accept-Language': PSEUDO_TAG,
    });
    expect(location).not.toBeNull();
    expect(location).not.toContain(PSEUDO_TAG);
  });

  it('still resolves an en-US header to a declared locale, not to the pseudo-locale', async () => {
    // Negotiation does not stop at an exact match: it falls back to the FIRST
    // language-subtag match in DECLARATION ORDER. `en` preceding `en-XA` is what
    // makes this safe, and that ordering is a bound, not an incidental.
    const location = await negotiate({ 'Accept-Language': 'en-US' });
    expect(location).not.toBeNull();
    expect(location).not.toContain(PSEUDO_TAG);
  });
});

describe('the two exported views', () => {
  const declaresPseudo = (LOCALES as readonly string[]).includes(PSEUDO_TAG);

  it('narrows the pseudo-locale out of the user-facing view when one is declared', () => {
    // The denominator for the negotiation assertions above on a DECLARING
    // project. Without it, a build whose pseudo-locale silently failed to be
    // declared at all would satisfy the whole file — having nothing to negotiate
    // is not the same as refusing.
    //
    // Stated as an implication rather than skipped, so the box is real on both
    // project shapes: a project declaring none has nothing to narrow, and the
    // two views must then be equal.
    if (declaresPseudo) {
      expect([...USER_FACING_LOCALES]).not.toContain(PSEUDO_TAG);
      expect(USER_FACING_LOCALES.length).toBe(LOCALES.length - 1);
    } else {
      expect([...USER_FACING_LOCALES]).toEqual([...LOCALES]);
    }
  });

  it('never lets the user-facing view be empty', () => {
    // The one way every positive control above could go vacuous at once.
    expect(USER_FACING_LOCALES.length).toBeGreaterThan(0);
    expect([...USER_FACING_LOCALES]).toContain(DEFAULT_LOCALE);
  });
});
