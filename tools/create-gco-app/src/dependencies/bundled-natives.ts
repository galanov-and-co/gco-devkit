/**
 * Derivation of the SDK-blessed dependency specs from the pinned Expo SDK's own
 * `bundledNativeModules.json` — the file expo-doctor reads to decide whether a
 * mobile app's native versions are the ones its SDK supports.
 *
 * WHY: `catalog:mobile` restates, for every native the app installs, a version
 * that Expo alone decides. Nothing checked that restatement, and it went wrong
 * the moment Expo shipped a patch: `expo` was pinned on a tilde, so it floated
 * to the newest 57.0.x while the natives beside it stayed put. 57.0.8 moved
 * `react-native-screens`, 57.0.9 moved `react-native`, `-reanimated` and
 * `-worklets` — and a freshly scaffolded app reported 19/20 checks, exit 1. The
 * catalog comment named its own validity window ("verified for 57.0.4→57.0.7")
 * and the window expired with nothing watching it. A comment is not a gate.
 *
 * THE SOURCE IS THE INSTALLED PACKAGE, NOT A COPY. `bundledNativeModules.json`
 * ships inside the `expo` tarball, so the authoritative answer for "what does
 * expo@X bless?" is readable offline from `node_modules/expo` once `expo` is a
 * devDependency at exactly the catalog's pin. That is the same trick the
 * `react-native` devDependency already plays for the Android `targetSdk`
 * (`android-api-level.test.ts`), for the same reason: a hand-maintained table of
 * SDK→native versions in this repo would be one more copy that can go stale —
 * exactly the failure being closed. Nothing here restates a version.
 *
 * OFFLINE AND DETERMINISTIC. No registry call, so the gate reports on the diff
 * rather than on what npm happened to publish overnight.
 */

/** One catalog entry judged against what the pinned SDK blesses for it. */
export interface NativeSpecMismatch {
  name: string;
  /** The `catalog:mobile` value. */
  catalog: string;
  /** The spec `bundledNativeModules.json` publishes for that package. */
  blessed: string;
  reason: string;
}

const EXACT = /^(\d+)\.(\d+)\.(\d+)$/;
const TILDE = /^~(\d+)\.(\d+)\.(\d+)$/;

/**
 * Whether a catalog spec is admissible for a blessed spec.
 *
 * Expo publishes two shapes in `bundledNativeModules.json` and the catalog
 * mirrors whichever it is given:
 *
 * - **Blessed exact** (`0.86.2`) — one version works, so the catalog must carry
 *   that same version. Anything else is what expo-doctor flags.
 * - **Blessed tilde** (`~4.26.0`) — Expo accepts the whole patch series, so the
 *   catalog may carry the same tilde (letting patches self-advance inside the
 *   blessed set, as `react-native-safe-area-context` and `react-native-web`
 *   already do) or an exact version from inside it.
 *
 * THE TWO CATALOG SHAPES ARE JUDGED DIFFERENTLY AGAINST A TILDE BLESSING, and
 * the asymmetry is the whole point — it is what a floor means for something that
 * can move versus something that cannot:
 *
 * - A **tilde** catalog value is compared on `major.minor` ONLY, and its patch
 *   floor is deliberately ignored. `expo-router: ~57.0.2` against a blessed
 *   `~57.0.9` is not drift: the catalog range admits everything up to the same
 *   `<57.1.0` ceiling and resolution takes the NEWEST published, so it lands on
 *   a blessed version by itself. Comparing floors here would fail every `expo-*`
 *   entry on every SDK patch, for no defect.
 * - An **exact** catalog value resolves to precisely itself and can never move
 *   up, so it must additionally sit at or above the blessed floor. Dropping that
 *   check green-lights a pin that expo-doctor rejects — `expo-constants: 57.0.2`
 *   against a blessed `~57.0.8` matches on `major.minor` and installs 57.0.2
 *   forever (measured: 18/20, exit 1). That is the shape the catalog was in
 *   before this guard existed, and `react-native-screens: 4.25.2` was caught
 *   only because its MINOR differed; a same-minor floor move is invisible
 *   without this comparison, and both `expo-constants` and `expo-updates`
 *   already carry same-minor floor moves in the live manifest.
 *
 * KNOWN BOUNDARY, fail-closed: a **caret** blessing is not modelled and falls to
 * literal string equality. The manifest carries two (`@expo/vector-icons`,
 * `react-native-bootsplash`) and neither is a `catalog:mobile` key today. If a
 * future SDK moves one into the catalog, `expo install --fix`'s own output gets
 * flagged even where expo-doctor would accept it. That is the safe direction and
 * it self-resolves — the failure message already says to keep Expo's spec SHAPE,
 * so copying the caret across clears it. Model carets here only if that becomes
 * routine; do not loosen the comparison to make one pass.
 */
function isAdmissible(catalog: string, blessed: string): boolean {
  const blessedTilde = TILDE.exec(blessed);

  if (!blessedTilde) {
    // Blessed exact (or a shape this derivation does not model — treated as
    // exact, so an unmodelled shape fails loudly rather than passing silently).
    return catalog === blessed;
  }

  const [, blessedMajor, blessedMinor, blessedPatch] = blessedTilde;

  const catalogTilde = TILDE.exec(catalog);
  if (catalogTilde) {
    return catalogTilde[1] === blessedMajor && catalogTilde[2] === blessedMinor;
  }

  const catalogExact = EXACT.exec(catalog);
  if (catalogExact) {
    const [, major, minor, patch] = catalogExact;
    return (
      major === blessedMajor &&
      minor === blessedMinor &&
      // Numeric, never lexicographic: '10' < '9' as strings.
      Number(patch) >= Number(blessedPatch)
    );
  }

  return false;
}

/**
 * Every `catalog:mobile` entry the pinned SDK blesses but the catalog states
 * differently. An empty array is the invariant holding.
 *
 * Keys absent from `bundledNativeModules.json` are not judged: `expo` itself,
 * `babel-preset-expo`, `@react-native/jest-preset` and the Jest/ESLint tooling
 * are not native modules, and expo-doctor does not police them.
 */
export function findNativeSpecMismatches(
  mobileCatalog: Record<string, string> | undefined,
  bundledNativeModules: Record<string, string>,
): NativeSpecMismatch[] {
  return Object.entries(mobileCatalog ?? {})
    .filter(([name]) => name in bundledNativeModules)
    .filter(([name, catalog]) => !isAdmissible(catalog, bundledNativeModules[name]!))
    .map(([name, catalog]) => {
      const blessed = bundledNativeModules[name]!;
      return {
        name,
        catalog,
        blessed,
        reason: TILDE.test(blessed)
          ? `catalog pins ${catalog}, but the SDK blesses the ${blessed} series`
          : `catalog pins ${catalog}, but the SDK blesses exactly ${blessed}`,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
