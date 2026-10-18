/**
 * The error family this package throws.
 *
 * Every failure mode here is loud on purpose. A misformatted date in a locale
 * nobody on the team reads is invisible until a user reports it; a thrown,
 * named error is caught by the first test that exercises the path.
 */

import type { LocaleTag } from './locale.js';

/** Base class, so a consumer can catch the whole family in one clause. */
export class I18nError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'I18nError';
  }
}

/**
 * A required `Intl` API, or the locale data behind it, is absent from this
 * runtime. Thrown by {@link assertIntlCapabilities}; never thrown lazily from
 * inside a formatting call, so the failure surfaces at startup rather than at
 * the first render that happens to need it.
 */
export class IntlCapabilityError extends I18nError {
  /** Names of the absent constructors, e.g. `['Intl.ListFormat']`. */
  readonly missingApis: readonly string[];
  /** `<api>:<locale>` pairs whose constructor exists but has no locale data. */
  readonly missingLocaleData: readonly string[];

  constructor(missingApis: readonly string[], missingLocaleData: readonly string[]) {
    const parts: string[] = [];
    if (missingApis.length > 0) {
      parts.push(`missing Intl APIs: ${missingApis.join(', ')}`);
    }
    if (missingLocaleData.length > 0) {
      parts.push(`missing locale data: ${missingLocaleData.join(', ')}`);
    }
    super(
      `This runtime cannot format correctly (${parts.join('; ')}). ` +
        'On React Native, import "@galanov-and-co/i18n/polyfill/react-native" ' +
        'before any other application module, and register the active ' +
        "language's data through loadIntlData (src/utils/i18n/intl-data.ts, " +
        'written by `gco-i18n sync`; run it again if the file is stale).',
    );
    this.name = 'IntlCapabilityError';
    this.missingApis = missingApis;
    this.missingLocaleData = missingLocaleData;
  }
}

/** A string is not a canonically-spelled BCP 47 language tag. */
export class InvalidLocaleTagError extends I18nError {
  readonly tag: string;

  constructor(tag: string) {
    super(
      `"${tag}" is not a canonically-spelled BCP 47 language tag. Expected ` +
        'language[-Script][-REGION][-variant] with canonical casing and no ' +
        'extension sequence (for example "en", "pt-BR", "sr-Latn-RS").',
    );
    this.name = 'InvalidLocaleTagError';
    this.tag = tag;
  }
}

/**
 * A money amount was not an integer count of minor units. `19.99` is the
 * classic shape of this bug: read as minor units it is 19.99 cents, and the
 * formatter would render `$0.20` without complaint.
 */
export class InvalidMoneyAmountError extends I18nError {
  readonly amount: number;

  constructor(amount: number) {
    super(
      `Money amount ${String(amount)} is not an integer. Amounts are counts of ` +
        'minor units (cents, pence, yen) — pass 1999, not 19.99.',
    );
    this.name = 'InvalidMoneyAmountError';
    this.amount = amount;
  }
}

/**
 * The `i18n` settings of `.gco.spec.json` are invalid. `problems` lists every
 * one found, so a spec with three mistakes is fixed in one pass.
 */
export class I18nSpecError extends I18nError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`.gco.spec.json i18n is invalid:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'I18nSpecError';
    this.problems = problems;
  }
}

/** A key the compiled catalog does not hold. */
export class MissingMessageError extends I18nError {
  readonly key: string;
  readonly locale: LocaleTag;

  constructor(key: string, locale: LocaleTag) {
    super(
      `No message "${key}" in the ${locale} catalog. Add it to i18n/en.json and run \`gco-i18n sync\`, ` +
        'or correct the key at the call site.',
    );
    this.name = 'MissingMessageError';
    this.key = key;
    this.locale = locale;
  }
}

/** A message was formatted without a value for one of its arguments. */
export class MissingParamError extends I18nError {
  readonly key: string;
  readonly locale: LocaleTag;
  readonly param: string;

  constructor(key: string, locale: LocaleTag, param: string) {
    super(`Message "${key}" (${locale}) needs parameter "${param}"; pass it at the call site.`);
    this.name = 'MissingParamError';
    this.key = key;
    this.locale = locale;
    this.param = param;
  }
}

/** A message carries a tag the call site gave no mapping for. */
export class UnmappedTagError extends I18nError {
  readonly key: string;
  readonly locale: LocaleTag;
  readonly tag: string;

  constructor(key: string, locale: LocaleTag, tag: string) {
    super(
      `Message "${key}" (${locale}) has tag <${tag}> and the call site maps none; pass a "${tag}" mapping ` +
        'to t.html or t.jsx. There are no default mappings.',
    );
    this.name = 'UnmappedTagError';
    this.key = key;
    this.locale = locale;
    this.tag = tag;
  }
}

/** Why a catalog could not be read. */
export type CatalogFailure =
  | { readonly reason: 'pseudo-in-production' }
  | { readonly reason: 'not-served'; readonly path: string; readonly status: number };

/** The catalog of a language could not be read: a pseudo tag in production, or ASSETS did not serve its file. */
export class CatalogNotFoundError extends I18nError {
  readonly locale: LocaleTag;
  readonly failure: CatalogFailure;

  constructor(locale: LocaleTag, failure: CatalogFailure) {
    super(
      failure.reason === 'pseudo-in-production'
        ? `Pseudo-locale ${locale} is refused in production; serve it only with mode 'staging' or 'development'.`
        : failure.path.startsWith('/_i18n/intl/')
          ? `No format data for ${locale}: ASSETS answered ${String(failure.status)} for ${failure.path}. ` +
            "Serve the files `./build`'s `writeFormatData` writes for workerd at /_i18n/intl/."
          : `No catalog for ${locale}: ASSETS answered ${String(failure.status)} for ${failure.path}. ` +
            'Run `gco-i18n sync` so the compiled catalog is uploaded with the static assets.',
    );
    this.name = 'CatalogNotFoundError';
    this.locale = locale;
    this.failure = failure;
  }
}

/** What {@link CatalogTooLargeError} reports about the file that did not fit. */
export interface CatalogTooLargeDetail {
  readonly path: string;
  readonly bytes: number;
  /** Bytes the cache cannot drop to make room: its Tier 0 languages', and, for a catalog, its language's format data. */
  readonly pinnedBytes: number;
  readonly maxBytes: number;
}

/** A file does not fit the isolate's cache bound even with every language it may drop dropped. */
export class CatalogTooLargeError extends I18nError {
  readonly locale: LocaleTag;
  readonly path: string;
  readonly bytes: number;
  readonly pinnedBytes: number;
  readonly maxBytes: number;

  constructor(locale: LocaleTag, detail: CatalogTooLargeDetail) {
    super(
      `${detail.path} for ${locale} is ${String(detail.bytes)} bytes; with ${String(detail.pinnedBytes)} bytes ` +
        `the cache cannot drop it exceeds maxBytes ${String(detail.maxBytes)}. Raise catalogFor's maxBytes ` +
        'or split the catalog.',
    );
    this.name = 'CatalogTooLargeError';
    this.locale = locale;
    this.path = detail.path;
    this.bytes = detail.bytes;
    this.pinnedBytes = detail.pinnedBytes;
    this.maxBytes = detail.maxBytes;
  }
}

/**
 * A language loads FormatJS format data in workerd, and the Worker was built from `./workers/lean`, which carries no
 * FormatJS class to register it with. Thrown by that entry's `catalogFor` before any format data is read: the
 * language is never formatted with the engine's own data instead.
 */
export class FormatClassesMissingError extends I18nError {
  readonly locale: LocaleTag;
  /** The data sets the language loads in workerd (`formatDataSets`). */
  readonly sets: readonly string[];

  constructor(locale: LocaleTag, sets: readonly string[]) {
    super(
      `${locale} loads FormatJS format data for ${sets.join(', ')} in workerd, and this Worker was built from ` +
        '"@galanov-and-co/i18n/workers/lean", which carries no FormatJS class. Run `gco-i18n sync` and import ' +
        'catalogFor from the src/i18n/catalog.ts it writes, which names the entry the shipped languages need.',
    );
    this.name = 'FormatClassesMissingError';
    this.locale = locale;
    this.sets = sets;
  }
}
