/**
 * Derivation of the "Expo-coupled" subset of the `catalog:mobile` dependency
 * set — the packages that are exempt from the scaffolded app's supply-chain
 * maturity gate (`minimumReleaseAge`).
 *
 * WHY: scaffolded mobile apps ship a 7-day maturity gate, but their CI runs
 * `expo-doctor`, which demands the absolute-latest Expo patch set. For ~7 days
 * after any Expo release the gate holds the Expo-coupled packages below the
 * latest patch and expo-doctor goes red — even though the catalog is fully
 * SDK-aligned. The fix is to exempt ONLY the Expo-coupled packages from the gate
 * (so they track the latest patch expo-doctor wants) while every other
 * dependency — the whole default catalog and any community / app-added
 * package — keeps the full 7-day buffer.
 *
 * "Expo-coupled" (authoritative) = every key in the installed `expo` package's
 * `bundledNativeModules.json`  ∪  the Expo-published packages (`expo`, `expo-*`,
 * `@expo/*`, `*-expo`). The pnpm workspace is written BEFORE install, so we
 * cannot read `bundledNativeModules.json` from the (not-yet-installed) `expo`
 * package. Instead we classify the CLOSED set of `catalog:mobile` keys by name:
 * the namespaced arm (`expo` / `expo-*` / `@expo/*` / `*-expo`) is fully
 * autonomous, and the non-namespaced native modules that `bundledNativeModules`
 * blesses but that carry no Expo namespace are matched by the React-Native
 * family prefix plus a tiny set of cross-SDK-stable names (`react`, `react-dom`,
 * `@sentry/react-native`). This reproduces the authoritative set exactly for the
 * shipped catalog (verified against `expo@57`'s real `bundledNativeModules.json`).
 * Because it re-derives from the catalog at scaffold / update time, a future SDK
 * bump regenerates the exclude list in lockstep with no manual edits.
 *
 * CONTAINMENT: this runs ONLY over `catalog:mobile` keys and emits EXACT package
 * names — never a wildcard. The `react-native-*` selector is an INTERNAL filter
 * over that closed set; it is never emitted, so a community `react-native-<x>`
 * an app adds later is NOT exempted and keeps the maturity buffer.
 */

/**
 * Tooling / test packages that live in `catalog:mobile` for version-isolation
 * reasons (ESLint 9, the Jest 29 ecosystem, React types) but are NOT
 * Expo-coupled: they are absent from `bundledNativeModules.json` and expo-doctor
 * never checks them, so they MUST keep the maturity buffer. None of these match
 * the coupled patterns below — this explicit denylist documents the contract and
 * guards against a future coupled-looking rename silently slipping the gate.
 */
const GATED_TOOLING: ReadonlySet<string> = new Set([
  'eslint',
  'jest',
  '@types/jest',
  '@types/react',
  '@testing-library/react-native',
  'react-test-renderer',
]);

/**
 * Native modules that `bundledNativeModules.json` blesses but whose names carry
 * no Expo / React-Native prefix. Cross-SDK-stable (React core + Sentry's RN
 * SDK), so this is a fixed classifier input, not per-SDK maintenance.
 */
const NON_NAMESPACED_NATIVES: ReadonlySet<string> = new Set([
  'react',
  'react-dom',
  '@sentry/react-native',
]);

/**
 * Classify a single `catalog:mobile` key as Expo-coupled. Not exported: the
 * classifier is only sound over the closed, template-controlled catalog key
 * set, never over arbitrary app-added dependencies.
 */
function isExpoCoupled(name: string): boolean {
  if (GATED_TOOLING.has(name)) return false;
  // Expo-published packages.
  if (
    name === 'expo' ||
    name.startsWith('expo-') ||
    name.startsWith('@expo/') ||
    name.endsWith('-expo')
  ) {
    return true;
  }
  // React-Native core + native modules (react-native-svg, -reanimated, …).
  if (name === 'react-native' || name.startsWith('react-native-')) return true;
  // Non-namespaced natives (react, react-dom, @sentry/react-native).
  return NON_NAMESPACED_NATIVES.has(name);
}

/**
 * The sorted, EXACT package names from `catalog:mobile` that are Expo-coupled
 * and therefore exempt from the maturity gate. Wildcard-free by construction —
 * the emitted `minimumReleaseAgeExclude` list adds these to the first-party
 * `@galanov-and-co/*` entry.
 */
export function deriveExpoCoupledPackages(
  mobileCatalog: Record<string, string> | undefined,
): string[] {
  return Object.keys(mobileCatalog ?? {})
    .filter(isExpoCoupled)
    .sort();
}
