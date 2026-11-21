/**
 * The language picker's link for each language: the route the reader is on, in that language, under the page's
 * serving base. The picker switches the page, never sends the reader home.
 *
 * `servingBasePath` is `/` or `/<component>/`, as `BaseLayout.astro` derives it; `route` is the page's path after its
 * language segment, with no leading slash (`''` on a language's home).
 */
export function pickerHref(servingBasePath: string, tag: string, route: string): string {
  return `${servingBasePath}${tag}/${route}`;
}
