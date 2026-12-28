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
 * business carrying a 24-entry Expo catalog in its data model, so the catalogs
 * arrive with the first mobile component (`ensureNamedCatalogs`), for `create` as
 * for `add`.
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
 * `addComponent` writes both for a mobile component and for no other, each decided
 * by {@link hasMobileComponent}.
 */
export const MOBILE_ONLY_CATALOGS: readonly string[] = ['expo', 'mobile'];

/**
 * The single condition the Expo catalog and the notifier's caller both hang off.
 * Call this rather than re-deriving `type === 'mobile'` at either site.
 */
export function hasMobileComponent(components: readonly Component[]): boolean {
  return components.some((component) => component.type === 'mobile');
}
