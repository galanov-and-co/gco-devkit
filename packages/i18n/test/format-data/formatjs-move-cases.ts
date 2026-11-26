/**
 * The registry languages the FormatJS majors move touches (decision 78): the 12 whose every format set is their
 * `format_locale`'s, and gn, pap, ts and tpi, formatted from the data carried in `vendor/formatjs-data`. Shared by the
 * Node, web-realm and Workers tests.
 */

/** The 12 with all four format sets masked, and the locale each formats them as. */
export const MASKED: Readonly<Record<string, string>> = {
  ht: 'fr',
  ny: 'en',
  dv: 'en',
  iu: 'en',
  ss: 'en-ZA',
  ve: 'en-ZA',
  nr: 'en-ZA',
  'mni-Mtei': 'en-u-nu-mtei',
  'kaa-Latn': 'uz',
  ltg: 'lv',
  myv: 'ru',
  skr: 'ur',
};

/** The four the pinned FormatJS dropped, formatted from their carried files. */
export const CARRIED = ['gn', 'pap', 'ts', 'tpi'] as const;

/** South African numbers, as ss, ve and nr print them: U+00A0 groups and a comma decimal. */
export const SOUTH_AFRICAN = {
  'number.decimal': '1 234 567,891',
  'number.percent': '25,6%',
  'number.currency.USD': 'US$1 234,50',
} as const;

/** mni-Mtei's numbers, in Meetei Mayek digits (U+ABF0–U+ABF9). */
export const MEETEI = {
  'number.decimal': '꯱,꯲꯳꯴,꯵꯶꯷.꯸꯹꯱',
  'number.percent': '꯲꯵.꯶%',
  'number.currency.USD': '$꯱,꯲꯳꯴.꯵꯰',
} as const;
export const BENGALI_SCRIPT = /[ঀ-৿]/u;

/**
 * What the package printed for each of the four on the held majors (intl-datetimeformat 7.9.0, intl-numberformat
 * 9.5.0, intl-relativetimeformat 12.4.0, intl-listformat 8.4.0) with the language's own data, by `samples`' keys.
 */
export const HELD: Readonly<Record<(typeof CARRIED)[number], Readonly<Record<string, string>>>> = {
  gn: {
    'date.full': '2026 Jasypateĩ 24, Araapy',
    'date.long': '2026 Jasypateĩ 24',
    'date.medium': '2026 Jasypateĩ 24',
    'date.medium+time': '2026 Jasypateĩ 24 03:30 PM',
    'date.months.long': 'Jasyteĩ | Jasykõi | Jasyapy | Jasyrundy | Jasypo | Jasypoteĩ | Jasypokõi | Jasypoapy | Jasyporundy | Jasypa | Jasypateĩ | Jasypakõi',
    'date.weekdays.long': 'Arakõi | Araapy | Ararundy | Arapo | Arapoteĩ | Arapokõi | Arateĩ',
    'date.weekdays.short': 'Arakõi | Araapy | Ararundy | Arapo | Arapoteĩ | Arapokõi | Arateĩ',
    'number.decimal': '1,234,567.891',
    'number.negative': '-0.5',
    'number.percent': '25.6%',
    'number.currency.USD': 'US$\u00a01,234.50',
    'number.currency.EUR': '€\u00a01,234.50',
    'list.and.3': 'A, B, C',
    'list.or.3': 'A, B, or C',
    'relativeTime.always': '-1 d | +2 d | -3 h | +1 m | -5 y',
    'relativeTime.auto': 'yesterday | today | tomorrow',
  },
  pap: {
    'date.full': '2026 Novèmber 24, djamars',
    'date.long': '2026 Novèmber 24',
    'date.medium': '2026 Novèmber 24',
    'date.medium+time': '2026 Novèmber 24 15:30',
    'date.months.long': 'Yanüari | Febrüari | Mart | Aprel | Mei | Yüni | Yüli | Ougùstùs | Sèptèmber | Òktober | Novèmber | Desèmber',
    'date.weekdays.long': 'djaluna | djamars | djarason | djaweps | djabièrnè | djasabra | djadumingu',
    'date.weekdays.short': 'djaluna | djamars | djarason | djaweps | djabièrnè | djasabra | djadumingu',
    'number.decimal': '1,234,567.891',
    'number.negative': '-0.5',
    'number.percent': '25.6%',
    'number.currency.USD': 'US$\u00a01,234.50',
    'number.currency.EUR': '€\u00a01,234.50',
    'list.and.3': 'A, B, C',
    'list.or.3': 'A, B, or C',
    'relativeTime.always': '-1 d | +2 d | -3 h | +1 m | -5 y',
    'relativeTime.auto': 'yesterday | today | tomorrow',
  },
  ts: {
    'date.full': '2026 Hukuri 24, Ravumbirhi',
    'date.long': '2026 Hukuri 24',
    'date.medium': '2026 Huk 24',
    'date.medium+time': '2026 Huk 24 15:30',
    'date.months.long': 'Sunguti | Nyenyenyani | Nyenyankulu | Dzivamisoko | Mudyaxihi | Khotavuxika | Mawuwani | Mhawuri | Ndzhati | Nhlangula | Hukuri | N’wendzamhala',
    'date.weekdays.long': 'Musumbhunuku | Ravumbirhi | Ravunharhu | Ravumune | Ravuntlhanu | Mugqivela | Sonta',
    'date.weekdays.short': 'Mus | Bir | Har | Ne | Tlh | Mug | Son',
    'number.decimal': '1\u00a0234\u00a0567,891',
    'number.negative': '-0,5',
    'number.percent': '25,6%',
    'number.currency.USD': 'US$\u00a01\u00a0234,50',
    'number.currency.EUR': '€\u00a01\u00a0234,50',
    'list.and.3': 'A, B, C',
    'list.or.3': 'A, B, or C',
    'relativeTime.always': '-1 d | +2 d | -3 h | +1 m | -5 y',
    'relativeTime.auto': 'yesterday | today | tomorrow',
  },
  tpi: {
    'date.full': '2026 Novemba 24, Tunde',
    'date.long': '2026 Novemba 24',
    'date.medium': '2026 Novemba 24',
    'date.medium+time': '2026 Novemba 24 03:30 PM',
    'date.months.long': 'Janueri | Februeri | Mas | Epril | Me | Jun | Julai | Ogas | Septemba | Oktoba | Novemba | Desemba',
    'date.weekdays.long': 'Mande | Tunde | Trinde | Fonde | Fraide | Sarere | Sande',
    'date.weekdays.short': 'Mande | Tunde | Trinde | Fonde | Fraide | Sarere | Sande',
    'number.decimal': '1,234,567.891',
    'number.negative': '-0.5',
    'number.percent': '25.6%',
    'number.currency.USD': '1,234.50\u00a0US$',
    'number.currency.EUR': '1,234.50\u00a0€',
    'list.and.3': 'A, B, C',
    'list.or.3': 'A, B, or C',
    'relativeTime.always': '-1 d | +2 d | -3 h | +1 m | -5 y',
    'relativeTime.auto': 'yesterday | today | tomorrow',
  },
};

/** The keys a Worker's kept dates (`KEPT_DATE_OPTIONS`) print as the full data does: no month alone. */
export const KEPT_KEYS = (key: string): boolean => !key.startsWith('date.months');

/** The package's formatters `samples` calls: the module namespace in Node and workerd, the bundle's `i18n` in a realm. */
export interface Formatters {
  formatNumber(value: number, locale: string, options?: Intl.NumberFormatOptions): string;
  formatCurrency(money: { amount: number; currency: string }, locale: string): string;
  formatDate(value: number, locale: string, options?: Intl.DateTimeFormatOptions): string;
  formatList(items: string[], locale: string, options?: Intl.ListFormatOptions): string;
  formatRelativeTime(value: { value: number; unit: Intl.RelativeTimeFormatUnit }, locale: string, options?: Intl.RelativeTimeFormatOptions): string;
}

/**
 * One sample per kind, keyed as the held measurement keyed them. Self-contained, so a realm can run its source: it
 * reads nothing from the module around it.
 */
export function samples(i18n: Formatters, tag: string): Record<string, string> {
  const at = Date.UTC(2026, 10, 24, 15, 30, 5);
  const utc = { timeZone: 'UTC' } as const;
  const months = Array.from({ length: 12 }, (_, m) => Date.UTC(2026, m, 15, 12));
  const days = Array.from({ length: 7 }, (_, d) => Date.UTC(2026, 10, 23 + d, 12));
  const date = (options: Intl.DateTimeFormatOptions) => (value: number) => i18n.formatDate(value, tag, { ...utc, ...options });
  const relative = (options: Intl.RelativeTimeFormatOptions, pairs: [number, Intl.RelativeTimeFormatUnit][]) =>
    pairs.map(([value, unit]) => i18n.formatRelativeTime({ value, unit }, tag, options)).join(' | ');
  return {
    'date.full': date({ dateStyle: 'full' })(at),
    'date.long': date({ dateStyle: 'long' })(at),
    'date.medium': date({ dateStyle: 'medium' })(at),
    'date.medium+time': date({ dateStyle: 'medium', timeStyle: 'short' })(at),
    'date.months.long': months.map(date({ month: 'long' })).join(' | '),
    'date.weekdays.long': days.map(date({ weekday: 'long' })).join(' | '),
    'date.weekdays.short': days.map(date({ weekday: 'short' })).join(' | '),
    'number.decimal': i18n.formatNumber(1234567.891, tag),
    'number.negative': i18n.formatNumber(-0.5, tag),
    'number.percent': i18n.formatNumber(0.256, tag, { style: 'percent', maximumFractionDigits: 1 }),
    'number.currency.USD': i18n.formatCurrency({ amount: 123450, currency: 'USD' }, tag),
    'number.currency.EUR': i18n.formatCurrency({ amount: 123450, currency: 'EUR' }, tag),
    'list.and.3': i18n.formatList(['A', 'B', 'C'], tag, { type: 'conjunction' }),
    'list.or.3': i18n.formatList(['A', 'B', 'C'], tag, { type: 'disjunction' }),
    'relativeTime.always': relative({}, [[-1, 'day'], [2, 'day'], [-3, 'hour'], [1, 'month'], [-5, 'year']]),
    'relativeTime.auto': relative({ numeric: 'auto' }, [[-1, 'day'], [0, 'day'], [1, 'day']]),
  };
}
