/**
 * The three browser plural gaps accepted as pinned exceptions (decisions.md PD-87, the orchestrator's ruling of
 * 2026-09-30). Plural rules are not a format-data set under option B, so nothing loads the CLDR rules of `iu` in Gecko
 * or of `tpi` in WebKit and Gecko, and each engine selects by a rule of its own. A message carries only the
 * language's CLDR categories, and ICU select falls back to `other` for a category the message lacks: `tpi` renders
 * as CLDR says, and `iu` in Gecko renders `other` where CLDR selects `two`. `plural-exceptions.engines.test.ts`
 * pins each engine's categories and the rendered message, so an engine that changes turns it red.
 */
import type { Engine } from '../../src/registry/sets.js';

export interface PluralException {
  engine: Engine;
  /** The Playwright browser the engine ships in. */
  target: 'webkit' | 'firefox';
  code: string;
  /** CLDR 48's plural categories for the language, as Node (ICU 78.3) resolves them. */
  cldr: readonly Intl.LDMLPluralRule[];
  /** The category the engine selects for 0, 1, 2 and 3. */
  engineSelects: readonly Intl.LDMLPluralRule[];
  /** The counts, of 0 to 3, whose rendered message differs from the CLDR render. */
  differsFromCldrAt: readonly number[];
}

export const PLURAL_EXCEPTIONS: readonly PluralException[] = [
  { engine: 'gecko', target: 'firefox', code: 'iu', cldr: ['one', 'two', 'other'], engineSelects: ['other', 'one', 'other', 'other'], differsFromCldrAt: [2] },
  { engine: 'webkit', target: 'webkit', code: 'tpi', cldr: ['other'], engineSelects: ['other', 'one', 'other', 'other'], differsFromCldrAt: [] },
  { engine: 'gecko', target: 'firefox', code: 'tpi', cldr: ['other'], engineSelects: ['other', 'one', 'other', 'other'], differsFromCldrAt: [] },
];

/** What the registry test refuses for each exception, and accepts under PD-87. */
export const PLURAL_EXCEPTION_REFUSALS: readonly string[] = PLURAL_EXCEPTIONS.map(
  ({ engine, code }) => `${engine}: ${code}.plural: the engine lacks it and the app loads nothing for it`,
);
