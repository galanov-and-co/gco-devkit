/**
 * The packages `mode:ssr` declares, as `getDependencyChanges('ssr')` installs them
 * (`templates/components/website/scripts/dependency-install.ts`). `parity/ssr-packages.unit.test.ts` holds this list
 * to that function, which the acceptance runner cannot import.
 */
export const SSR_PACKAGES: readonly string[] = [
  '@astrojs/cloudflare',
  'cf',
  '@cloudflare/workers-types',
  'satori',
  'satori-html',
  '@resvg/resvg-js',
];
