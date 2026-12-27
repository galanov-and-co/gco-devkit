import { localeCookie, OFFER_DISMISSED_COOKIE } from '@galanov-and-co/i18n/routing';

/** An offer the server wrote. The script of the language picker takes care of the one the browser chooses. */
const offer = document.querySelector<HTMLElement>('[data-lang-suggestion]');

offer?.querySelector('[data-lang-offer-close]')?.addEventListener('click', () => {
  document.cookie = OFFER_DISMISSED_COOKIE;
  offer.hidden = true;
});

const link = offer?.querySelector<HTMLAnchorElement>('a[data-lang-offer-link]');
link?.addEventListener('click', () => {
  document.cookie = localeCookie(link.hreflang);
});
