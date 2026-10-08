/**
 * A Worker that ships Tier 0 languages alone and so serves its `t` through `./workers/lean`'s `catalogFor`: the
 * bundle-input test builds it and reads its inputs.
 */
import { catalogFor } from '../../../src/workers/lean.js';
import type { AssetsEnv } from '../../../src/workers/lean.js';
import { toLocaleTag } from '../../../src/shared/locale.js';

export const LOCALES = ['en', 'ar', 'de', 'fr', 'ja', 'ru', 'zh-Hans'];

export default {
  async fetch(request: Request, env: AssetsEnv): Promise<Response> {
    const locale = new URL(request.url).searchParams.get('locale') ?? 'en';
    if (!LOCALES.includes(locale)) return new Response(null, { status: 404 });
    const t = (await catalogFor(env, toLocaleTag(locale), { mode: 'production' })) as unknown as (key: string) => string;
    return new Response(t('title'));
  },
};
