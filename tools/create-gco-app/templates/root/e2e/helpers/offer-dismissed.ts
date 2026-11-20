/**
 * The website's suggestion line, dismissed: the `lang-offer=1` cookie its close button writes
 * (`@galanov-and-co/i18n/picker`). The browser's language here is `en-US` (`createBaseConfig`), so
 * on a page in any other language the line would appear, at a moment the page's network decides, in
 * every test not about it. The config sets this state for every test; `language-picker.e2e.test.ts`
 * clears it, and `language-offer-dismissed.e2e.test.ts` keeps the proof that it holds.
 */
export const OFFER_DISMISSED_COOKIE = { name: 'lang-offer', value: '1' } as const;

/** A storage state that holds the dismissal for the host `baseURL` names, on every path. */
export function offerDismissedState(baseURL: string): {
  cookies: {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires: number;
    httpOnly: boolean;
    secure: boolean;
    sameSite: 'Lax';
  }[];
  origins: never[];
} {
  return {
    cookies: [
      {
        ...OFFER_DISMISSED_COOKIE,
        domain: new URL(baseURL).hostname,
        path: '/',
        expires: -1,
        httpOnly: false,
        secure: false,
        sameSite: 'Lax',
      },
    ],
    origins: [],
  };
}
