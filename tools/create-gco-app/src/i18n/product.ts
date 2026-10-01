/**
 * The scaffolder's two touches on a product's languages: it refuses a spec whose `i18n` block the templates cannot
 * serve, and it runs `gco-i18n sync` once the components exist, so a scaffold holds every file `sync` commits and
 * builds before its first install (`devkit/how-to/sync-and-check-locales.md` §2).
 */
import { formatReport, isNewShape, preflight, readProduct, sync } from '@galanov-and-co/i18n-tool';
import type { SyncResult } from '@galanov-and-co/i18n-tool';

import type { I18nBlock } from '../manifest/read.js';

/**
 * Refuse an `i18n` block that is not of the `maxTier` shape: the templates read their languages from what `sync`
 * writes, and `sync` reads only that shape.
 */
export function requireMaxTierShape(i18n: I18nBlock | undefined, specPath: string): void {
  if (isNewShape(i18n)) return;
  const found = i18n === undefined ? 'has no `i18n` block' : 'has an `i18n` block of the `locales` shape';
  throw new Error(
    `${specPath} ${found}; the frontend, Worker and mobile templates need the \`maxTier\` shape ` +
      '(`{ "defaultLocale": "en", "maxTier": 1 }`, devkit/how-to/sync-and-check-locales.md §1). ' +
      'Migrate the block, then run the command again.',
  );
}

/** Run `gco-i18n sync` on the product at `root`; a preflight problem throws with the tool's own report. */
export function syncProduct(root: string): SyncResult {
  const product = readProduct(root);
  const { problems, ready } = preflight(product, 'sync');
  if (ready === undefined) throw new Error(formatReport(problems, 'nothing was changed'));
  return sync(product, ready);
}
