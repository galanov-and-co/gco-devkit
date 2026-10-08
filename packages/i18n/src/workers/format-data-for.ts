/**
 * A Worker's format data under D13's option B (phase-7-cldr-data.md "Design"): the FormatJS data workerd lacks for a
 * language, read through `ASSETS` at `/_i18n/intl/<tag>.json` (written by `./build`'s `writeFormatData`) and
 * registered with the FormatJS classes, which the Worker's script carries. The data never enters the script.
 */
import { DateTimeFormat } from '@formatjs/intl-datetimeformat';
import ListFormat from '@formatjs/intl-listformat';
import { NumberFormat } from '@formatjs/intl-numberformat';
import RelativeTimeFormat from '@formatjs/intl-relativetimeformat';

import { clearFormatterCaches } from '../shared/format/cache.js';
import { registerFormatData } from '../shared/format-data.js';
import type { FormatJsClass } from '../shared/format-data.js';
import type { FormatJsBinding } from './catalog-for.js';

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};

/** `./workers`' binding: format data registers with the four FormatJS classes this module imports. */
export const FORMAT_JS: FormatJsBinding = {
  registerFormatData: (tag, data) => registerFormatData(tag, data, CLASSES),
  registerTimeZoneData: (data) => {
    (DateTimeFormat as unknown as { __addTZData(value: unknown): void }).__addTZData(data);
    clearFormatterCaches();
  },
};
