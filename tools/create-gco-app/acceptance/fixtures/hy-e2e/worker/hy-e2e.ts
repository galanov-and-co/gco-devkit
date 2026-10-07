/**
 * The `hy` E2E fixture's Worker routes (phase-7-cldr-data.md step 9). Acceptance fixture only; the templates never
 * emit it.
 * - `/hy-sample`: a number and a date in `hy` through `catalogFor`, which reads `hy`'s catalog and its format data
 *   (`/_i18n/intl/hy.json`) through `ASSETS`.
 * - `/hy-native`: the same values through workerd's own `Intl`, which lacks `hy`: the control that shows the data,
 *   not the engine, prints Armenian.
 */
import { toLocaleTag } from '@galanov-and-co/i18n';
import type { Hono } from 'hono';

import type { AppBindings } from './env.js';
// Written by `gco-i18n sync`: the `catalogFor` this Worker's languages need, the one with the FormatJS classes for `hy`.
import { catalogFor } from './i18n/catalog.js';

const NUMBER = 1234567.891;
const DAY = new Date('2026-01-15T12:00:00.000Z');

export function hyE2eRoutes(app: Hono<AppBindings>): void {
  app.get('/hy-sample', async (c) => {
    const t = await catalogFor(c.env, toLocaleTag('hy'), { mode: c.env.I18N_MODE, timeZone: 'UTC' });
    return c.text(t('sample', { n: NUMBER, d: DAY }));
  });
  app.get('/hy-native', (c) => {
    const number = new Intl.NumberFormat('hy').format(NUMBER);
    const date = new Intl.DateTimeFormat('hy', { dateStyle: 'long', timeZone: 'UTC' }).format(DAY);
    return c.text(`${number} · ${date}`);
  });
}
