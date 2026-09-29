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
import { TIME_ZONE_DATA_FILE, registerFormatData } from '../shared/format-data.js';
import type { FormatData, FormatJsClass } from '../shared/format-data.js';

const CLASSES = {
  number: NumberFormat as unknown as FormatJsClass,
  date: DateTimeFormat as unknown as FormatJsClass,
  relativeTime: RelativeTimeFormat as unknown as FormatJsClass,
  list: ListFormat as unknown as FormatJsClass,
};

/** The path `catalogFor` reads `tag`'s format data from. */
export const formatDataPath = (tag: string): string => `/_i18n/intl/${tag}.json`;

/** Registers one parsed format-data file for `tag`. */
export function registerWorkerFormatData(tag: string, data: FormatData): void {
  registerFormatData(tag, data, CLASSES);
}

/** The path `catalogFor` reads FormatJS's time-zone data from (decisions.md PD-88). */
export const TIME_ZONE_DATA_PATH = `/_i18n/intl/${TIME_ZONE_DATA_FILE}.json`;

/** Adds FormatJS's parsed time-zone data to the Worker's `DateTimeFormat`. */
export function registerWorkerTimeZoneData(data: unknown): void {
  (DateTimeFormat as unknown as { __addTZData(value: unknown): void }).__addTZData(data);
  clearFormatterCaches();
}
