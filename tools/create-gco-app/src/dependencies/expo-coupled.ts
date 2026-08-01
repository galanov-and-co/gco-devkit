/**
 * Derivation of the maturity-gate exemption for the Expo-coupled dependency set —
 * the packages that are exempt from the scaffolded app's supply-chain maturity
 * gate (`minimumReleaseAge`).
 *
 * WHY: scaffolded mobile apps ship a 7-day maturity gate, but their CI runs
 * `expo-doctor`, which demands the absolute-latest Expo patch set. For ~7 days
 * after any Expo release the gate holds the Expo-coupled packages below the
 * latest patch and expo-doctor goes red. The fix is to exempt ONLY the
 * Expo-coupled packages from the gate (so they track the latest patch expo-doctor
 * wants) while every other dependency — the whole default catalog and any
 * community / app-added package — keeps the full 7-day buffer.
 *
 * TWO KINDS OF EXEMPTION, and WHY the namespaced part must be a glob:
 *
 * 1. First-party **publisher namespaces** (emitted as globs). Floating `expo` to
 *    the latest patch pulls its whole TRANSITIVE Expo subtree to that patch too —
 *    `expo-font`, `expo-asset`, `expo-modules-core`, `@expo/cli`, `@expo/config`,
 *    … — and those transitive versions are just as fresh as `expo` itself.
 *    pnpm's `minimumReleaseAgeExclude` is matched **per package name and is NOT
 *    transitive**, so exempting the exact catalog names alone leaves the fresh
 *    transitive subtree gated and `pnpm install` hard-fails
 *    (`ERR_PNPM_NO_MATURE_MATCHING_VERSION` on e.g. `expo-font`). The transitive
 *    closure cannot be enumerated as fixed exact names (it shifts with every
 *    floated patch), so we exempt the publisher namespaces wholesale:
 *    `@expo/*` (a locked npm org scope — only Expo can publish there), `expo`,
 *    `expo-*` (Expo's module prefix), and `@react-native/*` (React Native's own
 *    locked org scope). This mirrors the existing first-party
 *    `@galanov-and-co/*` exemption: trusted publishers whose release stream the
 *    app must track, gate and all.
 *
 *    `@react-native/*` is here for exactly the reason `@expo/*` is, and the
 *    omission cost us a scaffolder that could not `pnpm install` at all:
 *    `babel-preset-expo` depends on `@react-native/babel-plugin-codegen` at an
 *    EXACT version, and `react-native` on seven more `@react-native/*` members
 *    the same way. They publish in lockstep with their exempted parents and are
 *    therefore exactly as fresh — so they hit the gate the parents are exempt
 *    from. Intermittent by nature: the gate only bites inside a version's 7-day
 *    window, so it fires for about a week after each RN release and self-heals
 *    in between, which reads like flaky infrastructure rather than a defect.
 *
 * 2. SDK-coupled packages OUTSIDE those namespaces (emitted as EXACT names). The
 *    React-Native family (`react-native`, `react-native-*`), `@sentry/react-native`,
 *    and the `*-expo` tooling (`babel-preset-expo`, `jest-expo`,
 *    `eslint-config-expo`) are Expo-coupled but not in a publisher
 *    namespace. These are emitted as EXACT catalog names — never a
 *    `react-native-*` glob, because `react-native-*` is a community-open prefix: a
 *    glob would also exempt a community `react-native-<x>` an app adds later.
 *
 * THE TEST FOR GLOBBING A NAMESPACE — can anyone but the vendor publish a name
 * that matches it? An npm **org scope** is registry-enforced: only the org's
 * members can publish into `@expo/`, `@react-native/` (maintainers
 * `react-native-bot`, `fb` — Meta only) or `@galanov-and-co/`, so globbing one
 * cannot admit a third party. An unscoped **prefix** is not enforced by anything;
 * `expo-*` is globbed because Expo is its only real publisher, while
 * `react-native-*` must not be, because the community publishes into it heavily.
 * Scope and prefix are different objects — `@react-native/` is a scope and
 * `react-native-` is a prefix, and treating the first as if it inherited the
 * second's danger is precisely the mistake this comment exists to prevent. Note
 * the hyphenated scopes `@react-native-async-storage/`, `@react-native-community/`
 * (see NON_NAMESPACED_NATIVES below) are neither: they are separate scopes owned
 * by other publishers, and nothing here globs them.
 *
 * CONTAINMENT: the only wildcards emitted are locked publisher scopes
 * (`@galanov-and-co/*`, `@expo/*`, `@react-native/*`) plus the first-party
 * `expo-*` prefix. The community-open `react-native-*`
 * prefix is NEVER globbed (its catalog members are listed exact), so community /
 * app-added packages stay gated — verified: a fresh `react-native-<x>` an app adds
 * is not exempt. And any key that also lives in the default `catalog:` is dropped
 * (see `deriveExpoCoupledExemptions`), so the entire default catalog keeps its
 * buffer. Because the exact part is derived from the catalog at scaffold / update
 * time, a future SDK bump regenerates it with no manual edits.
 */

/**
 * First-party publisher-namespace exemptions, emitted as globs. Stable across
 * SDK majors (the Expo and React Native org scopes + Expo's module prefix + the
 * SDK package itself), so this is a fixed input, not per-SDK maintenance. Covers
 * `expo` and its entire transitive `@expo/*` + `expo-*` closure, and the
 * `@react-native/*` members that `react-native` and `babel-preset-expo` pull in
 * at exact versions — none of which pnpm's per-name exclude can reach via exact
 * catalog names.
 */
const EXPO_PUBLISHER_GLOBS: readonly string[] = [
  '@expo/*',
  '@react-native/*',
  'expo',
  'expo-*',
];

/**
 * Tooling / test packages that live in `catalog:mobile` for version-isolation
 * reasons (ESLint 9, the Jest 29 ecosystem, React types) but are NOT
 * Expo-coupled: they are absent from `bundledNativeModules.json` and expo-doctor
 * never checks them, so they MUST keep the maturity buffer. None of these match
 * the coupled patterns below — this explicit denylist documents the contract and
 * guards against a future coupled-looking rename silently slipping the gate.
 *
 * A PUBLISHER GLOB WINS OVER THIS DENYLIST. `isExpoCoupled` short-circuits here,
 * so a name listed above is never emitted as an exact entry — but pnpm matches
 * the emitted `EXPO_PUBLISHER_GLOBS` per name at install time, and a package
 * inside one of those namespaces is exempt whether or not it is also named here.
 * `@react-native/jest-preset` is exactly that case: test tooling by nature,
 * exempt in practice because `@react-native/*` is globbed. That is acceptable
 * because the globbing test is about the PUBLISHER, not about what the package
 * does — only Meta can publish into `@react-native/`, its members ship in
 * lockstep with `react-native`, and there is no version of one that is fresh for
 * a different reason than its parent's (gating it merely fails the install:
 * `jest-expo@57.0.3` requires `^0.86.2`, and `0.86.2` is the only version in
 * range). What must NOT happen is that override being silent, so
 * `expo-coupled.test.ts` asserts no member of this set matches an emitted glob:
 * a name added here that a glob already covers fails loudly instead.
 *
 * EXPORTED for that assertion, and only for it. The guard has to read THIS set —
 * a hand-copied list in the test would go green on the one edit it exists to
 * catch (a maintainer adding a glob-covered name here and nowhere else), which
 * is the same defect it closes, one level up.
 */
export const GATED_TOOLING: ReadonlySet<string> = new Set([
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
 *
 * KNOWN CLASSIFIER BLIND SPOT (documented, no live gap): `bundledNativeModules`
 * also blesses scoped / suffixed natives whose names carry no Expo / RN prefix —
 * `@react-native-async-storage/*`, `@react-native-community/*`,
 * `@react-native-picker/picker`, `@shopify/react-native-skia`,
 * `@stripe/stripe-react-native`, `lottie-react-native` (suffix), … None ship in
 * `catalog:mobile` today. If a future SDK adds one to the catalog, the name
 * classifier treats it as gated and the partition test (`expo-coupled.test.ts`)
 * fails loudly — the fix is to add that name HERE (bundledNativeModules is the
 * arbiter of what is coupled), never to `GATED_TOOLING`.
 */
const NON_NAMESPACED_NATIVES: ReadonlySet<string> = new Set([
  'react',
  'react-dom',
  '@sentry/react-native',
]);

/**
 * True when `name` is already covered by a publisher-namespace glob above. Keep
 * this in lockstep with `EXPO_PUBLISHER_GLOBS`: it is what stops a glob-covered
 * catalog key ALSO being emitted as a redundant exact name, and what decides
 * whether the globs are emitted at all.
 */
function isExpoPublisherNamespaced(name: string): boolean {
  return (
    name === 'expo' ||
    name.startsWith('expo-') ||
    name.startsWith('@expo/') ||
    name.startsWith('@react-native/')
  );
}

/**
 * Classify a single `catalog:mobile` key as Expo-coupled. Not exported: the
 * classifier is only sound over the closed, template-controlled catalog key
 * set, never over arbitrary app-added dependencies.
 */
function isExpoCoupled(name: string): boolean {
  if (GATED_TOOLING.has(name)) return false;
  // Expo-published packages.
  if (isExpoPublisherNamespaced(name) || name.endsWith('-expo')) return true;
  // React-Native core + native modules (react-native-svg, -reanimated, …).
  if (name === 'react-native' || name.startsWith('react-native-')) return true;
  // Non-namespaced natives (react, react-dom, @sentry/react-native).
  return NON_NAMESPACED_NATIVES.has(name);
}

/**
 * The sorted exemption list emitted into `minimumReleaseAgeExclude` (alongside
 * the first-party `@galanov-and-co/*` template literal):
 *
 * - the fixed publisher-namespace globs (`@expo/*`, `@react-native/*`, `expo`,
 *   `expo-*`), which cover `expo` and its entire transitive Expo closure plus the
 *   `@react-native/*` members pulled in transitively at exact versions; plus
 * - EXACT names for the Expo-coupled `catalog:mobile` keys that are NOT in a
 *   publisher namespace (the React-Native family, `@sentry/react-native`, the
 *   `*-expo` tooling) AND not also present in the default `catalog:`.
 *
 * The default-catalog subtraction is a CONTAINMENT guarantee. pnpm's
 * `minimumReleaseAgeExclude` matches by package NAME across the whole workspace,
 * so exempting a name that also lives in the default catalog (`react` / `react-dom`
 * are pinned there for the frontend) would strip the 7-day buffer from the
 * default catalog too. Dropping shared keys keeps the ENTIRE default catalog
 * gated; those keys are exact-pinned in `catalog:mobile`, so omitting them is a
 * no-op for the mobile app (an exact mature pin is never gate-blocked).
 */
export function deriveExpoCoupledExemptions(
  mobileCatalog: Record<string, string> | undefined,
  defaultCatalog: Record<string, string> | undefined,
): string[] {
  const mobileKeys = Object.keys(mobileCatalog ?? {});
  const sharedWithDefault = new Set(Object.keys(defaultCatalog ?? {}));
  const exactNames = mobileKeys
    .filter(isExpoCoupled)
    .filter((name) => !isExpoPublisherNamespaced(name)) // covered by the globs
    .filter((name) => !sharedWithDefault.has(name)); // containment
  // Emit the publisher globs only when the catalog actually ships Expo-published
  // packages (so a non-Expo catalog gets no Expo exemption).
  const globs = mobileKeys.some(isExpoPublisherNamespaced) ? EXPO_PUBLISHER_GLOBS : [];
  return [...globs, ...exactNames].sort();
}
