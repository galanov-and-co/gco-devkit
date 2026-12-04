/**
 * `ny`'s own CLDR 48 date data, the month-name control's fixture (decisions.md PD-52): its months are the root
 * placeholders M01–M12. The FormatJS majors on CLDR 49 ship no `ny` (decision 78), so the fixture is
 * `@formatjs/intl-datetimeformat@7.9.0`'s `locale-data/ny.js`, byte for byte, from the tarball whose sha512 is
 * `vendor/formatjs-data/SOURCE`'s for that release.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

export const NY_OWN_DATE_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/formatjs-data/ny-date.js');

/** The arguments the fixture passes to `Intl.DateTimeFormat.__addLocaleData`, as `readPayload` reads a file. */
export function nyOwnDate(): unknown[] {
  const payload: unknown[] = [];
  const Intl = { DateTimeFormat: { __addLocaleData: (...data: unknown[]) => payload.push(...data) } };
  vm.runInNewContext(readFileSync(NY_OWN_DATE_FILE, 'utf8'), { Intl });
  return payload;
}
