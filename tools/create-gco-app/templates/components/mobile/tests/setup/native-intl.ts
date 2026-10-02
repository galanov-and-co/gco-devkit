/**
 * Node's own `Intl` constructors, captured before the React Native polyfill
 * (`@galanov-and-co/i18n/polyfill/react-native`) replaces them. A test that
 * needs them imports this module for its side effect FIRST, ahead of the
 * polyfill, and reads `NATIVE_INTL` in its ordinary imports.
 */
export const NATIVE_INTL = {
  PluralRules: Intl.PluralRules,
  NumberFormat: Intl.NumberFormat,
  DateTimeFormat: Intl.DateTimeFormat,
  RelativeTimeFormat: Intl.RelativeTimeFormat,
  ListFormat: Intl.ListFormat,
};
