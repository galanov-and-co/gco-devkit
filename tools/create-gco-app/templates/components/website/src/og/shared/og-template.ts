import { OG_HEIGHT, OG_WIDTH } from '@/og/shared/og-config.ts';

/**
 * The HTML of the site's one Open Graph image: the logo on the slate gradient, and no text. A link preview prints
 * the page's localized `og:title` and `og:description` beside it, so one image serves every page in every
 * language, and the renderer needs no font for any script.
 */
export function buildOGImageHTML(logoUrl: string): string {
  const logo =
    logoUrl === ''
      ? ''
      : `<img src="${logoUrl}" width="160px" height="160px" style="width:160px;height:160px;" alt=""/>`;
  return `<div style="display:flex;align-items:center;justify-content:center;width:${String(OG_WIDTH)}px;height:${String(OG_HEIGHT)}px;background:linear-gradient(180deg,rgb(51,65,85) 0%,rgb(45,55,72) 20%,rgb(30,41,59) 40%,rgb(25,39,52) 60%,rgb(20,32,44) 80%,rgb(15,23,42) 100%);">${logo}</div>`;
}
