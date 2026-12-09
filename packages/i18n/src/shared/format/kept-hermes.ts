/**
 * The `Intl.DateTimeFormat` Hermes installed, which the `./react-native` entry keeps before FormatJS's replaces the
 * global. The date path formats with it where FormatJS cannot print a language's calendar, and reads the device's
 * zone from it. Nothing is kept outside React Native, so the web's date path never sees it.
 *
 * The slot is a registered symbol on the global, so an entry evaluated again in the same runtime (a Fast Refresh),
 * when the global is already FormatJS's, finds the class kept the first time and keeps it.
 */
const KEPT = Symbol.for('@galanov-and-co/i18n/hermes-date-time-format');

interface Slot {
  [KEPT]?: typeof Intl.DateTimeFormat;
}

/** Keeps `Class` as Hermes's own, unless a class is kept already or `Class` is FormatJS's (`polyfilled`). */
export function keepHermesDateTimeFormat(Class: typeof Intl.DateTimeFormat | undefined): void {
  const slot = globalThis as Slot;
  if (slot[KEPT] !== undefined || typeof Class !== 'function' || (Class as { polyfilled?: boolean }).polyfilled === true) return;
  slot[KEPT] = Class;
}

/** The kept Hermes `Intl.DateTimeFormat`, or `undefined` outside React Native. */
export const keptHermesDateTimeFormat = (): typeof Intl.DateTimeFormat | undefined => (globalThis as Slot)[KEPT];
