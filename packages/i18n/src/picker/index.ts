/**
 * The `./picker` entry point: the browser module a product's language picker runs, and the search the mobile sheet
 * shares. Importing it touches no browser global; only `initLanguagePicker` does, so React Native imports
 * `searchLanguages` from here.
 */
import { initOffer } from './offer.js';
import { bindPicker } from './picker.js';

export { leanMatch } from './match.js';
export { searchLanguages } from './search.js';
export type { SearchRow } from './search.js';

export interface LanguagePickerOptions {
  /** The match table `writeMatchTable` wrote for the product's shipped set (`./build`). */
  readonly table: string;
}

/**
 * Binds every `[data-lang-picker]` popover under `root`, and decides the suggestion line, `[data-lang-offer]`, there.
 *
 * @param options - the product's match table.
 * @param root - where to look; the document by default.
 */
export function initLanguagePicker(
  { table }: LanguagePickerOptions,
  root: ParentNode = document,
): void {
  for (const picker of root.querySelectorAll<HTMLElement>('[data-lang-picker]'))
    bindPicker(picker, table);
  void initOffer(table, root);
}
