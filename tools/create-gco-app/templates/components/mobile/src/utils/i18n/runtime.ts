/**
 * The message runtime (`@galanov-and-co/i18n`) over the catalogs the i18next
 * instance holds, compiled on first use per language. Only `RUNTIME_KEYS` go
 * through it. A bridge until `gco-i18n sync` writes compiled catalogs (the
 * AI-first localization plan, Phase 11): every interpolated value comes back
 * between U+2068 and U+2069, and a missing key or parameter throws.
 */
import { createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';
import type { T } from '@galanov-and-co/i18n';
import { compileSource, compileTranslation } from '@galanov-and-co/i18n/build';

import { i18n } from './instance';
import { DEFAULT_LOCALE } from './locales';

const RUNTIME_KEYS = ['home.title', 'home.apiCaption'] as const;

const held = new Map<string, T>();

/** The runtime keys a language's catalog holds, as the compiler takes them. */
function messagesOf(locale: string): Record<string, string> {
  const bundle = (i18n.getResourceBundle(locale, 'translation') ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    RUNTIME_KEYS.filter((key) => typeof bundle[key] === 'string').map((key) => [
      key,
      String(bundle[key]),
    ]),
  );
}

/** `t` for `locale`, compiled from its catalog against the default locale's. */
export function runtimeT(locale: string): T {
  const cached = held.get(locale);
  if (cached !== undefined) return cached;
  const english = Object.entries(messagesOf(DEFAULT_LOCALE));
  const source = compileSource(
    Object.fromEntries(english.map(([key, message]) => [key, { message, context: '' }] as const)),
  );
  const { catalog, problems } =
    locale === DEFAULT_LOCALE ? source : compileTranslation(messagesOf(locale), { locale, source });
  if (problems.length > 0) {
    const list = problems.map((p) => `${p.key}: ${p.problem}`).join('; ');
    throw new Error(`The ${locale} messages do not compile: ${list}`);
  }
  const tag = toLocaleTag(locale);
  const t = createT(catalog, { locale: tag, formatters: formattersFor(tag) });
  held.set(locale, t);
  return t;
}
