/**
 * `cloudflare:workers`, for vitest.
 *
 * It is a workerd built-in: outside workerd Vite cannot resolve the specifier
 * at all, so in SSR mode every test that reaches `src/i18n/server-t/ssr-workers.ts`
 * fails at import analysis, before any `vi.mock` factory could run. An alias is
 * the instrument, as for `astro:middleware` (`tests/helpers/vitest-helpers.ts`).
 *
 * `env.ASSETS` answers with the file at the request's path under `public/`,
 * where `gco-i18n sync` (run first by `test:unit`) writes the `_i18n/` catalogs
 * and format data the server `t` reads. Any other path answers 404. Unlike the
 * deployed binding, it does not apply `public/.assetsignore`, so it serves a
 * pseudo-locale's catalog; the server `t` refuses a pseudo-locale itself.
 * Its `ASSETS` has the shape `src/env.d.ts` merges into `Cloudflare.Env`.
 */

import type { AssetsEnv } from '@galanov-and-co/i18n/workers';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const PUBLIC = path.resolve(import.meta.dirname, '../../public');

async function fetchAsset(request: Request): Promise<Response> {
  const file = path.join(PUBLIC, decodeURIComponent(new URL(request.url).pathname));
  if (!file.startsWith(`${PUBLIC}${path.sep}`)) return new Response(null, { status: 404 });
  try {
    return new Response(await readFile(file));
  } catch {
    return new Response(null, { status: 404 });
  }
}

export const env: AssetsEnv = { ASSETS: { fetch: fetchAsset } };
