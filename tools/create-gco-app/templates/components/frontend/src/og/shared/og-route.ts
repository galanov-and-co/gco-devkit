import { OG_IMAGE_ROUTE } from './og-config.ts';

/**
 * Whether the SSR Workers endpoint's rest parameter names the site's one Open Graph image.
 *
 * The endpoint file, `src/pages/og/[...route].ts`, has no extension of its own, so the parameter carries the `.png`
 * of the URL the pages advertise (`getOGImagePath`). The static endpoint's file, `[...route].png.ts`, takes it off.
 */
export function isOgImageRoute(route: string | undefined): boolean {
  return route === `${OG_IMAGE_ROUTE}.png`;
}
