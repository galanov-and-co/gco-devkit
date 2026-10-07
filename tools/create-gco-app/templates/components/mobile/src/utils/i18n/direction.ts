/**
 * Layout direction from the resolved language, never from the device.
 *
 * React Native lays out right to left when `I18nManager.isRTL` is true, and
 * that value is read once, when the app starts. Left alone it follows the
 * device: Android flips for an Arabic device whatever language the app shows.
 * So at startup and on every change the app calls `allowRTL(rtl)` and
 * `forceRTL(rtl)` with its own language's direction; both persist, and take
 * effect at the next start. When `isRTL` already disagrees, the caller restarts.
 */
import { getLanguage, getPseudoLocale } from '@galanov-and-co/i18n/registry';
import type { Direction } from '@galanov-and-co/i18n/registry';
import { I18nManager } from 'react-native';

/** The registry's direction for a shipped tag (a pseudo-locale's own, `ar-XB` included). */
export function directionOf(tag: string): Direction {
  return getLanguage(tag)?.direction ?? getPseudoLocale(tag)?.direction ?? 'ltr';
}

/**
 * Point React Native at `tag`'s direction. Returns true when the running
 * layout disagrees, so the app must restart to show it.
 */
export function syncDirection(tag: string): boolean {
  const rtl = directionOf(tag) === 'rtl';
  I18nManager.allowRTL(rtl);
  I18nManager.forceRTL(rtl);
  return I18nManager.isRTL !== rtl;
}
