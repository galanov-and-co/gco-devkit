/**
 * Keeps the `Intl.DateTimeFormat` Hermes installed. The `./react-native` entry imports this module first, before the
 * `intl-datetimeformat` force import replaces the global with FormatJS's class.
 */
import { keepHermesDateTimeFormat } from '../shared/format/kept-hermes.js';

keepHermesDateTimeFormat(Intl.DateTimeFormat);
