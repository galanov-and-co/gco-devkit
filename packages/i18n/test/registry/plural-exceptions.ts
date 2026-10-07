/**
 * The pinned plural exceptions (decisions.md PD-140): each (engine, language) pair where the engine does not claim a
 * `plurals: cldr` language for `Intl.PluralRules` and the registry names no plural locale for it
 * (`PLURAL_LOCALES` in `src/registry/format.generated.ts`). Such an engine selects with the rule of the browser's
 * default locale, its UI language. The registry walk refuses each pair listed here by name and any other such pair
 * as a failure, and `plural-exceptions.engines.test.ts` pins what each listed engine selects.
 *
 * None today: every language an engine does not claim has a plural locale, proved per engine in
 * `plural-locales.engines.test.ts`.
 */
import type { Engine } from '../../src/registry/sets.js';

export interface PluralException {
  /** The tracking issue of the exception. */
  issue: string;
  engine: Engine;
  /** The Playwright browser the engine ships in. */
  target: 'webkit' | 'firefox';
  code: string;
  /** CLDR 48's plural categories for the language, as Node (ICU 78.3) resolves them. */
  cldr: readonly Intl.LDMLPluralRule[];
  /** The category the engine selects for 0, 1, 2 and 3 where the browser's default locale is `en-US`. */
  engineSelects: readonly Intl.LDMLPluralRule[];
  /** The counts, of 0 to 3, whose rendered message differs from the CLDR render there. */
  differsFromCldrAt: readonly number[];
}

export const PLURAL_EXCEPTIONS: readonly PluralException[] = [];

/** What the registry walk refuses for an (engine, language) pair with no plural locale. */
export const pluralRefusal = (engine: Engine, code: string): string =>
  `${engine}: ${code}.plural: the engine does not claim it and the registry names no plural locale for it`;

/** What the registry test refuses for each exception. */
export const PLURAL_EXCEPTION_REFUSALS: readonly string[] = PLURAL_EXCEPTIONS.map(({ engine, code }) => pluralRefusal(engine, code));
