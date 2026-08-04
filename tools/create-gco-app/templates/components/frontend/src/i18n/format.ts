/**
 * The one formatting boundary for frontend code.
 *
 * Formatting always receives the caller's explicit locale.  Keep the wrapper
 * thin: locale identity belongs to this project, while formatter construction,
 * caching, and currency minor-unit handling belong to the shared package.
 */
export {
  createComparator,
  formatCurrency,
  formatDate,
  formatDateToParts,
  formatList,
  formatNumber,
  formatRelativeTime,
} from '@galanov-and-co/i18n';
export type { CurrencyFormatOptions, MinorUnitMoney, RelativeTime } from '@galanov-and-co/i18n';
