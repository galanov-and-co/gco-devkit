/**
 * The browser plural gaps: three accepted as pinned exceptions (decisions.md PD-87, the orchestrator's ruling of
 * 2026-09-30), and nine more that PD-139's claim rule uncovered. Plural rules are not a format-data set under option B, so nothing loads the CLDR rules of `iu` in Gecko
 * or of `tpi` in WebKit and Gecko, and each engine selects by a rule of its own. A message carries only the
 * language's CLDR categories, and ICU select falls back to `other` for a category the message lacks: `tpi` renders
 * as CLDR says, and `iu` in Gecko renders `other` where CLDR selects `two`. `plural-exceptions.engines.test.ts`
 * pins each engine's categories and the rendered message, so an engine that changes turns it red.
 */
import type { Engine } from '../../src/registry/sets.js';

export interface PluralException {
  /** The ruling the exception stands under. */
  ruling: 'PD-87' | 'PD-139';
  engine: Engine;
  /** The Playwright browser the engine ships in. */
  target: 'webkit' | 'firefox';
  code: string;
  /** CLDR 48's plural categories for the language, as Node (ICU 78.3) resolves them. */
  cldr: readonly Intl.LDMLPluralRule[];
  /** The category the engine selects for 0, 1, 2 and 3 in a page whose locale is `en-US`. */
  engineSelects: readonly Intl.LDMLPluralRule[];
  /** The counts, of 0 to 3, whose rendered message differs from the CLDR render in that page. */
  differsFromCldrAt: readonly number[];
}

const ENGLISH = ['other', 'one', 'other', 'other'] as const;

/**
 * Every `plurals: cldr` language a browser does not claim for `Intl.PluralRules`. The engine selects with its
 * default locale's rule, the page's locale, so `engineSelects` holds in an `en-US` page only: in a `ja-JP` page
 * each selects `other` for every count (pinned in `plural-exceptions.engines.test.ts`).
 *
 * The first three are PD-87's. The nine under PD-139 were `true` in the registry until a capability required the
 * engine's claim: English's rule is their CLDR rule, so the probe, which ran under an English default, could not
 * tell the fallback from the language's own data. They are recorded here, not accepted by a ruling of their own.
 */
export const PLURAL_EXCEPTIONS: readonly PluralException[] = [
  { ruling: 'PD-87', engine: 'gecko', target: 'firefox', code: 'iu', cldr: ['one', 'two', 'other'], engineSelects: ENGLISH, differsFromCldrAt: [2] },
  { ruling: 'PD-87', engine: 'webkit', target: 'webkit', code: 'tpi', cldr: ['other'], engineSelects: ENGLISH, differsFromCldrAt: [] },
  { ruling: 'PD-87', engine: 'gecko', target: 'firefox', code: 'tpi', cldr: ['other'], engineSelects: ENGLISH, differsFromCldrAt: [] },
  ...(['kmr', 'pap'] as const).map(
    (code): PluralException => ({ ruling: 'PD-139', engine: 'webkit', target: 'webkit', code, cldr: ['one', 'other'], engineSelects: ENGLISH, differsFromCldrAt: [] }),
  ),
  ...(['ny', 'pap', 'ss', 'ts', 've', 'dv', 'nr'] as const).map(
    (code): PluralException => ({ ruling: 'PD-139', engine: 'gecko', target: 'firefox', code, cldr: ['one', 'other'], engineSelects: ENGLISH, differsFromCldrAt: [] }),
  ),
];

/** What the registry test refuses for each exception. */
export const PLURAL_EXCEPTION_REFUSALS: readonly string[] = PLURAL_EXCEPTIONS.map(
  ({ engine, code }) => `${engine}: ${code}.plural: the engine lacks it and the app loads nothing for it`,
);
