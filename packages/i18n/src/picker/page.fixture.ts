/**
 * The picker page the DOM tests and the markup check's tests start from: complete markup for the shipped set below,
 * each row the own name (`lang` and `dir`) and the page-language name, and two triggers.
 */

/** Tag, own name, `dir`, English name. */
const LANGUAGES: readonly (readonly [string, string, 'ltr' | 'rtl', string])[] = [
  ['ar', 'العربية', 'rtl', 'Arabic'],
  ['de', 'Deutsch', 'ltr', 'German'],
  ['en', 'English', 'ltr', 'English'],
  ['es', 'Español', 'ltr', 'Spanish'],
  ['fr', 'Français', 'ltr', 'French'],
  ['is', 'Íslenska', 'ltr', 'Icelandic'],
  ['pt', 'Português', 'ltr', 'Portuguese'],
  ['pt-PT', 'Português (Portugal)', 'ltr', 'European Portuguese'],
];

/** The shipped set the fixture's rows cover, with the two pseudo-locales a non-production build adds. */
export const SHIPPED = [...LANGUAGES.map(([tag]) => tag), 'en-XA', 'ar-XB'];

/**
 * The fixture page's body for a page in `current`, its rows in `LANGUAGES` order: with the module's hidden offer, or
 * with `suggestion` a line the server rendered whole, offering `ar`, in its place.
 */
export function pickerPage(current = 'en', { offer = true, suggestion = false } = {}): string {
  const rows = LANGUAGES.map(
    ([tag, own, dir, name]) =>
      `<li><a href="/${tag}/docs/" hreflang="${tag}"${tag === current ? ' aria-current="true"' : ''}>` +
      `<span lang="${tag}" dir="${dir}">${own}</span> <span>${name}</span></a></li>`,
  ).join('');
  return [
    '<button type="button" popovertarget="languages">Language</button>',
    '<div id="languages" popover data-lang-picker>',
    '<label>Search languages <input type="search" data-lang-search></label>',
    `<ul data-lang-list>${rows}</ul>`,
    '<p role="status" data-lang-empty hidden>No language matches</p>',
    '</div>',
    offer && !suggestion
      ? '<p data-lang-offer="/i18n/offer" hidden><span data-lang-offer-line></span> <a data-lang-offer-link></a> ' +
        '<button type="button" data-lang-offer-close>×</button></p>'
      : '',
    suggestion
      ? '<div data-lang-suggestion lang="ar" dir="rtl"><p><span data-lang-offer-line>هذه الصفحة بالعربية.</span> ' +
        '<a data-lang-offer-link href="/ar/docs/" hreflang="ar">اقرأها</a></p>' +
        '<button type="button" data-lang-offer-close aria-label="إغلاق">×</button></div>'
      : '',
    '<footer><button type="button" popovertarget="languages">Change language</button></footer>',
  ].join('');
}
