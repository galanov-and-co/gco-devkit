import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The website's suggestion line, dismissed: the `lang-offer=1` cookie its close button writes
 * (`@galanov-and-co/i18n/picker`). The browser's language here is `en-US` (`createBaseConfig`), so
 * on a page in any other language the line would appear, at a moment the page's network decides, in
 * every test not about it. Global setup writes this state for the stack's address, the config sets it
 * for every test; `language-picker.e2e.test.ts` clears it, and `language-offer-dismissed.e2e.test.ts`
 * keeps the proof that it holds.
 */
export const OFFER_DISMISSED_COOKIE = { name: 'lang-offer', value: '1' } as const;

/**
 * The storage-state file the config points every test at. Global setup writes it for the host it
 * chooses: the config is read before global setup runs, when `BASE_URL` may be unset or carry another
 * tool's value (a Vitest worker passes `/`), so the config parses no URL.
 */
export const OFFER_DISMISSED_STATE_FILE = path.join(
  import.meta.dirname,
  '..',
  '.e2e',
  'offer-dismissed.state.json',
);

/** Writes {@link offerDismissedState} for `baseURL` to {@link OFFER_DISMISSED_STATE_FILE}. */
export function writeOfferDismissedState(baseURL: string): void {
  mkdirSync(path.dirname(OFFER_DISMISSED_STATE_FILE), { recursive: true });
  writeFileSync(OFFER_DISMISSED_STATE_FILE, JSON.stringify(offerDismissedState(baseURL), null, 2));
}

/** A storage state that holds the dismissal for the host `baseURL` names, on every path. */
function offerDismissedState(baseURL: string): {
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
