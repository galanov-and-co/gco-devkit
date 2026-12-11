/**
 * The `./react-native` entry keeps the engine's own `Intl.DateTimeFormat` for the dates of a language whose calendar
 * FormatJS cannot print: in a fresh Node realm that runs the entry, as Hermes runs it, th, fa, ps and azb print the
 * Buddhist and Persian calendars through Node's own class, while the global is FormatJS's. Node's ICU prints the
 * dates iOS prints in every case the device probe measured; its times may differ (th's short time).
 */
import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import type { Context } from 'node:vm';
import { beforeAll, describe, expect, it } from 'vitest';

import { bundleEntries, dataFiles } from './format-data/react-native-alone.ts';
import { WALK_TIMEOUT_MS } from './timeouts.ts';

const LONG = { dateStyle: 'long', timeZone: 'UTC' } as const;
const INSTANT = Date.UTC(2026, 0, 15, 12);

/** A realm that ran `entries` `times` times, then `code`'s FormatJS data, as the generated loader registers it. */
function realm(entries: Script, code: string, times = 1): Context {
  const context = createContext({});
  for (let run = 0; run < times; run += 1) entries.runInContext(context);
  for (const file of dataFiles(code)) new Script(readFileSync(file, 'utf8'), { filename: file }).runInContext(context);
  return context;
}

/** `code`'s long date of {@link INSTANT} through the package's `formatDate`, and whether the global is FormatJS's. */
function print(context: Context, code: string): { date: string; polyfilled: boolean } {
  const expression = `JSON.stringify({
    date: globalThis.i18n.formatDate(${INSTANT}, globalThis.i18n.toLocaleTag(${JSON.stringify(code)}), ${JSON.stringify(LONG)}),
    polyfilled: Intl.DateTimeFormat.polyfilled === true,
  })`;
  return JSON.parse(new Script(expression).runInContext(context) as string) as { date: string; polyfilled: boolean };
}

describe('the ./react-native entry’s dates in a language whose calendar FormatJS cannot print', () => {
  let entries: Script;
  beforeAll(async () => {
    entries = await bundleEntries();
  }, WALK_TIMEOUT_MS);

  it('prints th, fa, ps and azb in their own calendar through the engine’s class, the global FormatJS’s', () => {
    const printed = Object.fromEntries(['th', 'fa', 'ps', 'azb'].map((code) => [code, print(realm(entries, code), code)]));
    expect(printed).toEqual({
      th: { date: '15 มกราคม 2569', polyfilled: true },
      fa: { date: '۲۵ دی ۱۴۰۴', polyfilled: true },
      ps: { date: new Intl.DateTimeFormat('ps-u-ca-persian', LONG).format(INSTANT), polyfilled: true },
      azb: { date: '۲۵ دی ۱۴۰۴', polyfilled: true },
    });
  });

  it('keeps the class it kept first when the entry is evaluated again in the same realm', () => {
    expect(print(realm(entries, 'th', 2), 'th')).toEqual({ date: '15 มกราคม 2569', polyfilled: true });
  });
});
