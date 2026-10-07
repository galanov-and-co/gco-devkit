/**
 * A Worker that serves a `t` through `./workers`' `catalogFor`, as one shipping a language that loads format data
 * does (`ne`, Tier 1): the bundle-input test builds it and reads its inputs.
 */
import { catalogFor } from '../../../src/workers/index.js';
import type { AssetsEnv } from '../../../src/workers/index.js';
import { toLocaleTag } from '../../../src/shared/locale.js';

export const LOCALES = ['en', 'fr', 'ne'];

export default {
  async fetch(request: Request, env: AssetsEnv): Promise<Response> {
    const locale = new URL(request.url).searchParams.get('locale') ?? 'en';
    if (!LOCALES.includes(locale)) return new Response(null, { status: 404 });
    const t = (await catalogFor(env, toLocaleTag(locale), { mode: 'production' })) as unknown as (key: string) => string;
    return new Response(t('title'));
  },
};
