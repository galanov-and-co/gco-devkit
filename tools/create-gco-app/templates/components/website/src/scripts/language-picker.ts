/**
 * The site's only client script: binds the header's language picker and decides the suggestion line, through the
 * markup `LanguagePicker.astro` and `LanguageOffer.astro` render. `picker-table.ts` is the match table `gco-i18n sync`
 * writes for the production set.
 */
import { initLanguagePicker } from '@galanov-and-co/i18n/picker';

import { MATCH_TABLE } from '../i18n/picker-table';

initLanguagePicker({ table: MATCH_TABLE });
