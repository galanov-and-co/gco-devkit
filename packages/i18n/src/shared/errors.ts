/**
 * The error family this package throws.
 *
 * Every failure mode here is loud on purpose. A misformatted date in a locale
 * nobody on the team reads is invisible until a user reports it; a thrown,
 * named error is caught by the first test that exercises the path.
 */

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
        'before any other application module, then the @formatjs locale-data ' +
        'entry for each locale the project declares.',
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
