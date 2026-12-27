import type { Component } from '../engine/template.js';

/**
 * WHICH NAMED CATALOGS A PROJECT CARRIES, AND THE ONE CONDITION THEY SHARE WITH
 * THE NOTIFIER'S CALLER.
 *
 * `catalog:expo` and `catalog:mobile` exist to serve a mobile component and
 * nothing else: no template outside `components/mobile/` consumes either as a
 * DEPENDENCY SPEC. The other mentions under `templates/` all reason ABOUT the
 * catalog rather than resolving from it — this file's own rendered output, the
 * notifier workflow that reads the pin, and `root/renovate.json`, which freezes
 * `pnpm.catalog.expo` so no bot moves a row there. A project with no Expo has no
 * business carrying a 24-entry Expo catalog in its data model, so the emission is
 * derived from the components rather than emitted unconditionally and explained
 * away as inert.
 *
 * THE INVARIANT, AND WHY IT IS ONE FUNCTION RATHER THAN TWO AGREEING CONDITIONS.
 * `gco-doctor`'s `expo-notifier` rule (H1) requires that a workspace declaring a
 * named catalog with an `expo` key ALSO carries a scheduled caller of
 * `gco-mobile-expo-adoptable.yml`. That rule keys on the CATALOG rather than on
 * a component type, deliberately and with its reasoning written down — the
 * subject is the thing that can go stale, and a repository may declare its
 * mobile component under any path. So the rule is right, and the burden is on
 * the emission: `catalogs.expo` present MUST be equivalent to a mobile component
 * present.
 *
 * That equivalence held only by coincidence before, and the coincidence broke:
 * the catalog was emitted whenever any named catalog existed, while
 * `shouldRenderCommonWorkflow` gated the caller on a mobile component. Every
 * website-only, worker-only or go-only scaffold was therefore born with an
 * unclearable H1 error on a REQUIRED check. Both sides now call
 * {@link hasMobileComponent}, so the two cannot drift apart again without
 * someone editing this file.
 *
 * NOT CLOSED BY THE CALLER TEMPLATE EXISTING. Emitting the caller workflow
 * does not close the window on its own: the caller is mobile-gated and the catalog was not, so
 * the window stayed open for every non-mobile scaffold permanently. Gating the
 * catalog is what closes it.
 */
export const MOBILE_ONLY_CATALOGS: readonly string[] = ['expo', 'mobile'];

/**
 * The catalog of the shared UI library (`packages/ui-library`), which comes with a project's first website: the
 * releases its lint needs where the default catalog holds another one.
 */
export const UI_LIBRARY_CATALOG = 'ui-library';

/**
 * The single condition the Expo catalog and the notifier's caller both hang off.
 * Call this rather than re-deriving `type === 'mobile'` at either site.
 */
export function hasMobileComponent(components: readonly Component[]): boolean {
  return components.some((component) => component.type === 'mobile');
}

/**
 * The named catalogs this project's `pnpm-workspace.yaml` carries. Mobile-only
 * catalogs are dropped when no mobile component is present, and the UI library's
 * when no website is; every other named catalog passes through untouched, so
 * adding one is not silently gated by this.
 */
export function namedCatalogsFor(
  catalogs: Record<string, Record<string, string>>,
  components: readonly Component[],
): Record<string, Record<string, string>> {
  const unused = [
    ...(hasMobileComponent(components) ? [] : MOBILE_ONLY_CATALOGS),
    ...(components.some((component) => component.type === 'website') ? [] : [UI_LIBRARY_CATALOG]),
  ];
  return Object.fromEntries(Object.entries(catalogs).filter(([name]) => !unused.includes(name)));
}
