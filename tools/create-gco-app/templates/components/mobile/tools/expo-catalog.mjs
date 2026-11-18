/**
 * The Expo catalog boundary and the mobile singleton assertion — one derivation,
 * two gates.
 *
 * It lives in `tools/` because that is where this package keeps host-side Node
 * scripts (see `eslint.config.mjs`) — it never enters the app bundle.
 *
 * IT IS A DERIVATION, NOT A LIST. A hand-maintained set of "Expo-coupled"
 * package names rots silently: the SDK's blessed
 * set moves every release with nothing to notice (`expo-eas-client` entered
 * Expo's manifest between 57.0.0 and 57.0.9). The rules are the artefact; the
 * catalog is their output.
 *
 * WHY A `.mjs` ENGINE AND NOT ONLY A TEST. `security-scanning.md` §1 requires a
 * gate to distinguish "ran and found nothing" from "could not run", and that
 * distinction has to survive as an EXIT CODE. Jest cannot express it: every
 * failure it reports is exit 1, and a worker that kills itself to force another
 * code is reported as a crashed worker, still exit 1. So the derivation lives in
 * plain Node, the CLI at the bottom of this file owns the 0/1/2 contract and is
 * wired into `quality:local` ahead of everything else, and the two unit tests
 * import the same functions for readable per-assertion output. One engine, no
 * second implementation to drift.
 *
 * ── WHAT `catalog:expo` MEANS ─────────────────────────────────────────────────
 * "The pinned Expo SDK decides this version." Membership is DERIVED from the
 * installed `expo`, never listed — a membership list rots silently, because the
 * blessed set moves per SDK release with nothing to notice. Five rules, all
 * offline, to a fixpoint:
 *
 *   R1  the installed `expo`'s own `version`                    → `expo`
 *   R2  `expo/bundledNativeModules.json`                        → the blessed set
 *   R3  `expo/package.json` `dependencies`                      → `babel-preset-expo`, …
 *   R4  NON-OPTIONAL EXACT `dependencies`/`peerDependencies` of
 *       anything already derived, to a fixpoint                 → `test-renderer`, …
 *   R5  Expo's namespaces (`expo`, `expo-*`, `@expo/*`) AND
 *       `major(pkg) === major(expo)`, over DECLARED packages    → `@expo/html-elements`
 *
 * R4 SKIPS OPTIONAL ENTRIES: an optional exact peer states a compatibility fact
 * about a package that may not be present at all — not a version the SDK
 * decides. No member of the SDK 58 tree carries one, so the installed tree does
 * not exercise the rule; gco-devkit's `parity/catalog-boundary.unit.test.ts`
 * proves it on a fixture that builds one (`react-native@0.86.2`'s optional
 * exact peer on `@react-native/jest-preset`). R4'S RESOLUTION ROOT IS PINNED TO
 * THIS PACKAGE'S DIRECTORY, never to the installed `expo`'s own directory: the
 * two roots give materially different fixpoints and a fail-closed required test
 * must not compute a different thing depending on which root the runtime
 * happens to pick.
 *
 * R5's unscoped `expo-` prefix is a deliberate exemption from
 * `mobile/security.md` §5's "glob a namespace only when the registry enforces who
 * may publish into it": it is CONJOINED with the major test, it ranges only over
 * packages this package already declares (so nothing a stranger publishes is ever
 * an input), and its output selects a CATALOG rather than waiving a security
 * gate. It must not be cited as precedent for widening §5.
 *
 * ── THE EXCLUSION LISTS ───────────────────────────────────────────────────────
 * R1–R5 are all INCLUSION rules, so no edit to them can ever REMOVE a package the
 * fixpoint wrongly reached. The only honest escape is an explicit exclusion, and
 * it is bounded: every entry carries a reason and an EXPIRY CONDITION, and this
 * file POLICES ITS OWN LISTS — for each entry the whole evaluation is re-run
 * without it, and an entry that changes nothing is stale and fails the gate by
 * name. That check cannot drift from the rule it polices, because the authority
 * is the derivation itself rather than a second parser of a foreign format:
 * `check-stale-overrides` never opens this file, so it could not police these
 * lists whatever their format.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * This file's own directory.
 *
 * `import.meta.dirname` under Node, `__dirname` under Jest: the unit tests import
 * this module through jest-expo's `.mjs → babel-jest` transform, which rewrites it
 * to CommonJS and leaves `import.meta` an EMPTY OBJECT. Reading `.dirname` off it
 * there yields `undefined` and `path.resolve` throws before a single assertion
 * runs — which is a could-not-run dressed as a broken test suite. Both forms are
 * read so the one engine serves both callers.
 */
const HERE = import.meta.dirname ?? __dirname;

/**
 * Orders package names and version strings, both ASCII, by code unit: never by
 * the runtime's locale, so two hosts report findings in one order
 * (`portfolio/rules/i18n.md` §4).
 */
const byCodeUnit = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

/** The package directory this gate is anchored to — R4's pinned resolution root. */
export const MOBILE_DIR = path.resolve(HERE, '..');

/** The workspace file carrying `catalogs.expo`, two levels above the package. */
export const WORKSPACE_FILE = path.resolve(MOBILE_DIR, '..', '..', 'pnpm-workspace.yaml');

/**
 * A plain version with no range operator — `19.2.3`, `1.0.0-rc.1`. This is what
 * "exact" means in R4: `^0.36.0` and `~57.0.6` are ranges their author is content
 * to let move, and a range fixes nothing.
 */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Names Expo controls: the SDK itself, its unscoped prefix, and its npm scope. */
function inExpoNamespace(name) {
  return name === 'expo' || name.startsWith('expo-') || name.startsWith('@expo/');
}

function majorOf(version) {
  return Number.parseInt(String(version).split('.')[0], 10);
}

/** Raised for every "could not run" condition. The CLI turns it into exit 2. */
/**
 * Whether this module is being run as the CLI rather than imported.
 *
 * `import.meta.filename` is `undefined` under the Jest transform, which never
 * equals an argv entry — so the tests import the engine without any
 * `process.exit` firing underneath them.
 */
const IS_CLI = import.meta.filename !== undefined && process.argv[1] === import.meta.filename;

export class GateDidNotRun extends Error {
  constructor(message) {
    super(message);
    this.name = 'GateDidNotRun';
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * Node's `node_modules` walk from `fromDir` upwards, returning the package's
 * `package.json` path or `null`.
 *
 * DELIBERATELY NOT `require.resolve(name + '/package.json')`. That form honours
 * `exports` maps, and a package that does not export `./package.json` — which is
 * increasingly common — would throw and silently drop out of the fixpoint,
 * shrinking the derivation for a reason that has nothing to do with Expo. Reading
 * the file off disk asks the only question R4 has: "what does the copy resolved
 * from THIS directory declare?"
 */
export function resolvePackageJson({ name, fromDir }) {
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name, 'package.json');
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * R1–R5 to a fixpoint, against the installed tree.
 *
 * Returns a Map of package name → `{ rule, spec, reason }`, where `spec` is the
 * version specifier the rule FIXES (null for R5, which fixes membership by
 * namespace and major and so has no spec to compare), and `reason` is the human
 * sentence every failure message quotes.
 *
 * The first rule to reach a name owns it, in R1 → R2 → R3 → R5 → R4 order. That
 * ordering is what makes the reported reason the STRONGEST one: `expo` is R1 and
 * not "some dependency of a blessed package", and `test-renderer` is R4 (pinned
 * exactly by `jest-expo`) because no earlier rule reaches it at all.
 */
export function deriveExpoOwned({ mobileDir = MOBILE_DIR } = {}) {
  const mobilePkgPath = path.join(mobileDir, 'package.json');
  if (!existsSync(mobilePkgPath)) {
    throw new GateDidNotRun(`no package.json at ${mobilePkgPath} — the gate did not run`);
  }
  const mobilePkg = readJson(mobilePkgPath);
  const declared = { ...mobilePkg.dependencies, ...mobilePkg.devDependencies };
  const packageName = String(mobilePkg.name);

  const expoPkgPath = resolvePackageJson({ name: 'expo', fromDir: mobileDir });
  if (expoPkgPath === null) {
    throw new GateDidNotRun(
      `\`expo\` is not installed under ${mobileDir} — the catalog boundary cannot be derived, ` +
        'so this is "could not run", not "passed". Run `pnpm install` and re-run the gate.',
    );
  }
  const expoPkg = readJson(expoPkgPath);
  const bundledPath = path.join(path.dirname(expoPkgPath), 'bundledNativeModules.json');
  if (!existsSync(bundledPath)) {
    throw new GateDidNotRun(
      `expo@${expoPkg.version} ships no bundledNativeModules.json at ${bundledPath} — ` +
        'R2 has no source, so the gate did not run.',
    );
  }
  const bundled = readJson(bundledPath);
  if (Object.keys(bundled).length === 0) {
    throw new GateDidNotRun(
      `expo@${expoPkg.version}'s bundledNativeModules.json is empty — R2 has no source, ` +
        'so the gate did not run.',
    );
  }

  const members = new Map();
  const add = (name, entry) => {
    if (!members.has(name)) members.set(name, entry);
  };

  // R1 — the SDK pins itself.
  add('expo', {
    rule: 'R1',
    spec: expoPkg.version,
    reason: `the installed expo pins itself (expo@${expoPkg.version})`,
  });

  // R2 — the blessed natives.
  for (const [name, spec] of Object.entries(bundled)) {
    add(name, {
      rule: 'R2',
      spec,
      reason: `blessed as ${spec} by expo@${expoPkg.version} bundledNativeModules.json`,
    });
  }

  // R3 — the SDK's own runtime dependencies.
  for (const [name, spec] of Object.entries(expoPkg.dependencies ?? {})) {
    add(name, {
      rule: 'R3',
      spec,
      reason: `declared as ${spec} by expo@${expoPkg.version} dependencies`,
    });
  }

  // R5 — Expo's namespaces at the SDK's major, over DECLARED packages only.
  const expoMajor = majorOf(expoPkg.version);
  for (const name of Object.keys(declared).sort()) {
    if (!inExpoNamespace(name)) continue;
    const pkgPath = resolvePackageJson({ name, fromDir: mobileDir });
    if (pkgPath === null) continue;
    const installed = readJson(pkgPath).version;
    if (majorOf(installed) !== expoMajor) continue;
    add(name, {
      rule: 'R5',
      spec: null,
      reason:
        `in Expo's namespace at the SDK's major (${name}@${installed}, ` +
        `expo@${expoPkg.version} is major ${String(expoMajor)})`,
    });
  }

  // R4 — non-optional exact requirements of anything already derived, to a fixpoint.
  let changed = true;
  while (changed) {
    changed = false;
    for (const name of [...members.keys()]) {
      const pkgPath = resolvePackageJson({ name, fromDir: mobileDir });
      if (pkgPath === null) continue;
      const pkg = readJson(pkgPath);
      const optionalDeps = new Set(Object.keys(pkg.optionalDependencies ?? {}));
      const peerMeta = pkg.peerDependenciesMeta ?? {};
      const required = [
        ...Object.entries(pkg.dependencies ?? {})
          .filter(([dep]) => !optionalDeps.has(dep))
          .map(([dep, spec]) => [dep, spec, 'dependencies']),
        ...Object.entries(pkg.peerDependencies ?? {})
          .filter(([dep]) => peerMeta[dep]?.optional !== true)
          .map(([dep, spec]) => [dep, spec, 'peerDependencies']),
      ];
      for (const [dep, spec, field] of required) {
        if (!EXACT_VERSION.test(spec) || members.has(dep)) continue;
        add(dep, {
          rule: 'R4',
          spec,
          reason: `pinned exactly (${spec}) by ${name}@${pkg.version} ${field}`,
        });
        changed = true;
      }
    }
  }

  return {
    packageName,
    expoVersion: expoPkg.version,
    bundledKeys: new Set(Object.keys(bundled)),
    declared,
    members,
  };
}

/* -------------------------------------------------------------------------- */
/* The mobile importer's resolution subtree                                    */
/* -------------------------------------------------------------------------- */

/** Every package directly under one `node_modules`, scopes expanded. */
function nodeModulesEntries(nodeModulesDir) {
  if (!existsSync(nodeModulesDir)) return [];
  const found = [];
  for (const entry of readdirSync(nodeModulesDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(nodeModulesDir, entry.name);
    if (entry.name.startsWith('@')) {
      for (const scoped of readdirSync(full, { withFileTypes: true })) {
        if (scoped.name.startsWith('.')) continue;
        found.push(path.join(full, scoped.name));
      }
    } else {
      found.push(full);
    }
  }
  return found;
}

/** The package name a `node_modules` entry path stands for (`@scope/name` or `name`). */
function packageNameOf(entryPath) {
  const parent = path.basename(path.dirname(entryPath));
  const name = path.basename(entryPath);
  return parent.startsWith('@') ? `${parent}/${name}` : name;
}

/** The `node_modules` directory a real package path sits inside, or `null`. */
function containingNodeModules(realDir) {
  let dir = path.dirname(realDir);
  while (path.basename(dir) !== 'node_modules') {
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return dir;
}

/**
 * Every package reachable from this package's `node_modules`, as
 * name → version → { via }.
 *
 * HOW pnpm's ISOLATED LAYOUT IS WALKED. Every link resolves into
 * `node_modules/.pnpm/<pkg>@<version>_<peers>/node_modules/<pkg>`, and that store
 * directory holds the package ALONGSIDE exactly the dependencies resolved for it
 * — so a package's own dependencies are its SIBLINGS, not its children. Walking
 * `<real>/node_modules` alone (the flat-layout assumption) reaches only this
 * package's 71 direct dependencies and reports a clean tree over 94% of which it
 * never looked. Both directions are walked here, and the sibling direction is
 * taken only inside `.pnpm`, so a workspace link — whose siblings are somebody
 * else's dependencies — can never widen the subtree. Nor can a workspace link's
 * devDependencies: its own `node_modules` is followed only for the names it
 * declares as dependencies or optional dependencies.
 */
export function readSubtree({ mobileDir = MOBILE_DIR, packageName = '(the mobile package)' } = {}) {
  const root = path.join(mobileDir, 'node_modules');
  if (!existsSync(root)) {
    throw new GateDidNotRun(
      `no node_modules at ${root} — the resolution subtree cannot be read, so this is ` +
        '"could not run", not "passed". Run `pnpm install` and re-run the gate.',
    );
  }

  const copies = new Map();
  const visited = new Set();
  const queue = nodeModulesEntries(root).map((link) => ({ link, via: packageName }));

  while (queue.length > 0) {
    const { link, via } = queue.pop();
    let realDir;
    try {
      realDir = realpathSync(link);
    } catch {
      continue; // a broken link is not a resolved copy
    }
    if (visited.has(realDir)) continue;
    visited.add(realDir);

    const manifest = path.join(realDir, 'package.json');
    if (!existsSync(manifest)) continue;
    let meta;
    try {
      meta = readJson(manifest);
    } catch {
      continue;
    }
    if (typeof meta.name !== 'string' || typeof meta.version !== 'string') continue;

    if (!copies.has(meta.name)) copies.set(meta.name, new Map());
    const byVersion = copies.get(meta.name);
    if (!byVersion.has(meta.version)) byVersion.set(meta.version, { via });

    const self = `${meta.name}@${meta.version}`;
    const store = realDir.includes(`${path.sep}.pnpm${path.sep}`)
      ? containingNodeModules(realDir)
      : null;
    if (store !== null) {
      for (const sibling of nodeModulesEntries(store)) {
        if (sibling !== link) queue.push({ link: sibling, via: self });
      }
    }
    // A package outside the store is a workspace link: in this product, or the
    // devkit checkout `use-local-deps` links in. Its `node_modules` also holds
    // its devDependencies, which an installed copy never has, and those are
    // what its peers resolve to there; an installed copy resolves a peer to the
    // consumer's copy, which this walk reaches anyway. So only the names it
    // installs with are followed.
    const installs =
      store === null
        ? new Set(
            ['dependencies', 'optionalDependencies'].flatMap((field) =>
              Object.keys(meta[field] ?? {}),
            ),
          )
        : null;
    for (const child of nodeModulesEntries(path.join(realDir, 'node_modules'))) {
      if (installs !== null && !installs.has(packageNameOf(child))) continue;
      queue.push({ link: child, via: self });
    }
  }

  // Positive evidence that the walk actually walked (security-scanning.md §1).
  // Measured on freshly scaffolded apps at 2026-08-22T07:49Z, published
  // dependencies, maturity gate armed: 1123 distinct names mobile-only and 1124
  // website+mobile; a tree with a local devkit checkout linked in runs higher
  // still. The floor is not a pin on any of those — it is a separator. It sits
  // far under every measured graph and far over the ~70 a flat-layout walk would
  // report, so it fails loudly on the failure mode that matters — a walk that
  // quietly saw only the direct dependencies and reported a clean tree.
  if (copies.size < 400) {
    throw new GateDidNotRun(
      `the resolution subtree walk found only ${String(copies.size)} distinct packages under ` +
        `${root}, which is far below anything a real install produces — the walk did not run.`,
    );
  }
  for (const anchor of ['react', 'react-native', 'expo']) {
    if (!copies.has(anchor)) {
      throw new GateDidNotRun(
        `the resolution subtree walk did not reach \`${anchor}\` — the walk did not run.`,
      );
    }
  }

  return copies;
}

/* -------------------------------------------------------------------------- */
/* Exclusion lists — bounded, justified, and policed below                     */
/* -------------------------------------------------------------------------- */

/**
 * Packages the derivation reaches that Expo does NOT own, excluded from the
 * CATALOG BOUNDARY assertions.
 *
 * EMPTY, AND EXPECTED TO STAY EMPTY. R4 over-reaches — it also pulls in
 * `@sentry/browser`, `@sentry/core`, `@sentry/react`, `@sentry/types`,
 * `scheduler`, `xml2js`, `react-refresh`, `pretty-format` and
 * `jest-watch-typeahead` — but the boundary
 * assertions range only over what this package DECLARES, and it declares none of
 * them. R4 also reaches `@sentry/cli`, which this package DOES declare, and
 * which Expo does own: `@sentry/react-native` pins it exactly, so assertion [1]
 * grades it into `catalog:expo` at that version. `@sentry/core` is the plausible first entry: the day the app depends on
 * it directly, assertion [1] will demand it move into a catalog meaning "the
 * pinned Expo SDK decides this version", which for `@sentry/core` Expo does not.
 *
 * An entry here is a defect awaiting retirement, not a configuration knob.
 *
 * @type {import('./expo-catalog.d.mts').Exclusion[]}
 */
export const BOUNDARY_EXCLUSIONS = [];

/**
 * Refuse a precondition on an exclusion list that has no machinery to honour one.
 *
 * `requiresWorkspaceImporterUnder` lives on the SHARED {@link Exclusion} type, so
 * nothing about the type stops a boundary entry carrying it — and a boundary
 * entry carrying it would be silently wrong in three separate ways:
 * {@link boundaryFindings} suppresses by name alone and never consults
 * {@link exclusionApplies}, so the entry would suppress in every workspace shape
 * including the ones that do not create its collision; the staleness re-run below
 * passes no `importers`, so the entry would be judged as if its precondition were
 * met; and {@link unexercisedExclusions} is never called for this list, so an
 * inert entry would be invisible rather than reported.
 *
 * WHY A GUARD RATHER THAN WIRING THE MACHINERY THROUGH. The list is empty. Wiring
 * `importers` into the boundary half would ship three code paths that no entry
 * exercises — a gate carrying untested machinery is the same vacuity class this
 * file exists to prevent, and an unexercised suppression path is the worst place
 * to have one. So the narrow claim is made true instead: preconditions are a
 * SINGLETON-list feature, enforced here, and the day a boundary entry genuinely
 * needs one this throws at load with the three things to fix.
 *
 * Fail-closed by construction: it runs at module scope, so a malformed list stops
 * the gate rather than producing a green run over a suppression nobody graded —
 * and it guards every importer of this module, not just the CLI path.
 *
 * Throws {@link GateDidNotRun}, so it lands in the right half of this file's exit
 * contract. A plain `Error` escaping module scope would exit 1, and 1 is reserved
 * here for FINDINGS: a gate that could not evaluate its own suppression list has
 * not found anything, it has failed to run. The module-scope call below maps it
 * to 2 for the CLI, because `main()`'s handler cannot — module evaluation happens
 * first.
 *
 * @param {import('./expo-catalog.d.mts').Exclusion[]} exclusions
 * @param {string} listName
 */
export function assertNoPreconditions(exclusions, listName) {
  const offenders = exclusions
    .filter((entry) => entry.requiresWorkspaceImporterUnder !== undefined)
    .map((entry) => entry.name);
  if (offenders.length > 0) {
    throw new GateDidNotRun(
      `${listName} carries requiresWorkspaceImporterUnder on ` +
        `${offenders.join(', ')}, but nothing honours it for this list. ` +
        `Preconditions are a SINGLETON_EXCLUSIONS feature: boundaryFindings ` +
        `suppresses by name without exclusionApplies, its staleness re-run passes ` +
        `no importers, and unexercisedExclusions is never called for it. Wire all ` +
        `three through before adding a conditional entry here.`,
    );
  }
}

try {
  assertNoPreconditions(BOUNDARY_EXCLUSIONS, 'BOUNDARY_EXCLUSIONS');
} catch (error) {
  // Module evaluation runs before `main()` exists to catch anything, so the exit
  // contract is honoured here rather than left to a stack trace and exit 1.
  // Importers — the tests, and any consumer of the derivation — still get the
  // throw, which is the stronger guarantee and the reason this stays at module
  // scope.
  if (error instanceof GateDidNotRun && IS_CLI) {
    process.stderr.write(`expo-catalog: DID NOT RUN — ${error.message}\n`);
    process.exit(2);
  }
  throw error;
}

/**
 * Derived members allowed to resolve to more than one version inside the mobile
 * resolution subtree.
 *
 * THIS LIST IS NOT EMPTY ON ARRIVAL, AND THAT IS A DECISION RATHER THAN A
 * SURPRISE. The asserted set is `R1–R5 fixpoint ∩ subtree` — derived, never
 * listed, for the same reason catalog membership is derived. A hand list of five
 * (`react`, `react-dom`, `react-native`, `react-native-reanimated`,
 * `react-native-worklets`) was rejected because it passes green while the tree
 * carries duplicates it does not name.
 *
 * SIX ENTRIES: FIVE CANNOT BE DEDUPED, AND ONE DELIBERATELY IS NOT. Measured on
 * freshly scaffolded mobile-only and website+mobile apps on SDK 58.0.23, both
 * under the 7-day gate and ungated, `@react-native/normalize-colors`,
 * `pretty-format`, `@sentry/cli`, `flow-parser` and `expo-modules-autolinking`
 * are packages asked for at RANGES THAT DO NOT INTERSECT — there is no version
 * to dedupe to, so an override could only force some package outside its own
 * declared range, silently, since overrides are not peer-checked.
 * `react-refresh` is the other kind: a version satisfying everyone EXISTS, and
 * its entry says so and says why it is not taken. Do not read this list as "six
 * impossibilities" — five are impossible and one is a traded judgement, and a
 * suppression register whose summary overstates its entries is how the next
 * reader stops checking them.
 *
 * ONE ENTRY IS CONDITIONAL ON THE WORKSPACE SHAPE, and that field exists because
 * this file ships into every project the scaffolder emits while the list was
 * measured in ONE of them. `react-refresh` duplicates only where a second
 * workspace importer drags a newer copy in for pnpm's peer auto-resolution to
 * pick; in a mobile-only workspace there is one copy, the entry suppresses
 * nothing, and the self-policing check below would correctly call it stale — so
 * the gate would ship RED in every mobile-only scaffold. The fix is not to soften
 * the staleness check but to say what the entry rests on:
 * `requiresWorkspaceImporterUnder` names the importer whose presence creates the
 * second copy, read LIVE from `pnpm-workspace.yaml` rather than baked in at
 * scaffold time, so `create-gco-app add website` arms the entry with no edit
 * here. Where the precondition does not hold the entry is inert in BOTH
 * directions — it is not judged stale, and it suppresses nothing either, so a
 * duplicate arriving for some other reason is still reported by name.
 *
 * What makes all six cheap is the same fact: the hazard the assertion exists to
 * catch — an invalid hook call, or two native module registries — is a
 * WITHIN-ONE-RUNTIME hazard, and the packages that carry it (`react`, `react-dom`,
 * `react-native`, `react-native-reanimated`, `react-native-worklets`,
 * `test-renderer`, `scheduler`, every `expo-*` module the app loads) are
 * singletons here and are asserted as such. `expo-modules-autolinking` is the one
 * `expo-*` entry, and it is a build-time tool that the app bundle never loads.
 *
 * Each entry states the ranges that collide, because that is the fact whose change
 * retires it — and the retirement is automatic: `staleExclusions` re-runs the
 * assertion without the entry, and an entry that no longer suppresses a finding
 * fails this gate by name.
 *
 * @type {import('./expo-catalog.d.mts').Exclusion[]}
 */
export const SINGLETON_EXCLUSIONS = [
  {
    name: '@react-native/normalize-colors',
    reason:
      'the colour normaliser, at 0.74.89 and 0.88.1. `react-native-web@0.21.4` depends on ' +
      '`^0.74.1`, which stops below 0.75.0, while `react-native@0.88.1`, ' +
      '`expo-system-ui@58.0.7`, `expo-router@58.0.30` and `@expo/prebuild-config@58.0.20` ' +
      'all pin exactly 0.88.1. The ranges DO NOT INTERSECT, so there is no version to ' +
      'dedupe to. The 0.74 copy is reachable only through `react-native-web`, which the ' +
      'native runtime never loads; it is a pure-function module with no registry and no ' +
      'shared state.',
    expiry:
      'retire when `react-native-web` widens its `@react-native/normalize-colors` range onto ' +
      'the `react-native` line catalog:expo carries.',
  },
  {
    name: '@sentry/cli',
    reason:
      'the Sentry upload CLI, at 2.58.6 and 3.8.0, both inside `@sentry/react-native@8.28.0`: ' +
      'it pins `@sentry/cli` exactly at 3.8.0 (the copy this package declares and its ' +
      'upload steps run) and also pins `@sentry/bundler-plugins@10.75.2`, which asks for ' +
      '`^2.58.6`. Two majors, so the ranges DO NOT INTERSECT. It is a build-time binary ' +
      'that the app bundle never loads.',
    expiry:
      'retire when the `@sentry/bundler-plugins` that `@sentry/react-native` pins moves onto ' +
      'the 3.x CLI line its own `@sentry/cli` pin is on.',
  },
  {
    name: 'expo-modules-autolinking',
    reason:
      'the build-time native-module linker, at 58.0.17 and 58.1.0. `expo@58.0.23` declares ' +
      '`~58.0.17`; `@expo/prebuild-config@58.0.20`, reached through the `@expo/cli` caret ' +
      '(`^58.1.19`) the pinned SDK cannot fix, declares `~58.1.0`. The tildes DO NOT ' +
      'INTERSECT. It runs at prebuild and native-build time, never in the app bundle.',
    expiry:
      'retire when the `expo` pin in catalog:expo declares `expo-modules-autolinking` on the ' +
      'line `@expo/prebuild-config` asks for: `expo@58.0.24` and later declare `~58.1.0`.',
  },
  {
    name: 'flow-parser',
    reason:
      'the Flow parser Babel and Metro use to strip Flow types at build time, at 0.327.0, ' +
      '0.331.0 and 0.336.0, each an EXACT pin: `react-native@0.88.1` and its ' +
      '`@react-native/*@0.88.1` build packages pin 0.327.0, `metro-babel-transformer@0.87.1` ' +
      '(through `@expo/metro@58.0.0`, which pins `metro` 0.87.1) pins 0.331.0, and ' +
      "`metro-babel-transformer@0.87.3` (through `react-native`'s `^0.87.1` Metro) pins " +
      '0.336.0. Exact pins that differ DO NOT INTERSECT. It is in no bundle at all.',
    expiry:
      'retire when `react-native` and the Metro releases the SDK resolves pin one ' +
      '`flow-parser` version.',
  },
  {
    name: 'pretty-format',
    reason:
      'the Jest value formatter, at 29.7.0 and 30.5.1 — two majors, requested as `^29.7.0` ' +
      'by `expo@58.0.23` itself, by `react-native@0.88.1` and by the Jest 29 packages ' +
      '`@react-native/jest-preset@0.88.1` depends on, and as `^30.4.1` by ' +
      '`@testing-library/react-native@14.1.0` and by Jest 30. NO VERSION SATISFIES BOTH, so ' +
      'there is nothing to dedupe to. It formats values in failure output and holds no ' +
      'state a second copy could split.',
    expiry:
      'retire when `expo` and `react-native` reach the Jest 30 line ' +
      '`@testing-library/react-native` and Jest are already on.',
  },
  {
    name: 'react-refresh',
    reason:
      'the Fast Refresh plugin and runtime, at 0.14.2 and 0.18.0, and the mechanism is ' +
      'PEER AUTO-RESOLUTION rather than a version conflict — worth stating, because the ' +
      'other five entries are not this. `babel-preset-expo@58.0.25` declares `react-refresh` ' +
      'as a PEER at `>=0.14.0 <1.0.0` and nothing in this package declares it, so pnpm ' +
      "resolves that peer from whatever the WORKSPACE offers: a website importer's " +
      '`@vitejs/plugin-react@5.2.0` depends on 0.18.0, pnpm hands the preset that copy, and ' +
      '`react-native@0.88.1` keeps the 0.14.2 its own `^0.14.0` resolves to. THIS COULD BE ' +
      'DEDUPED — 0.14.2 satisfies every range in the tree — and it is not, for two reasons. ' +
      'An override would pin a transitive that `react-native` re-pins every minor. And the ' +
      'alternative fix, DECLARING `react-refresh` here so the peer resolves to the pinned ' +
      'copy, would add a 27th member to catalog:expo that the live app does not declare, ' +
      "breaking the invariant that the template's Expo-owned set is a strict SUBSET of the " +
      "app's. The cost is bounded: `react-refresh` is dev-only (Metro injects the runtime, " +
      'the preset applies the Babel plugin) and is in no production bundle, so the worst ' +
      'case is a Fast Refresh skew in the dev loop.',
    expiry:
      'retire when `react-native` and `babel-preset-expo` land on one `react-refresh` line ' +
      '— either because the preset narrows its peer range onto the version React Native ' +
      'depends on, or because React Native moves up to the 0.18 line.',
    // The second copy has no source inside this package's own dependencies: it
    // arrives because a WEBSITE importer put 0.18.0 in the workspace for pnpm to
    // resolve the preset's peer against. With no website the peer resolves onto
    // `react-native`'s own 0.14.2, there is one copy, and this entry must be
    // inert rather than stale — a mobile-only, worker+mobile or root+mobile
    // workspace is a first-class shape, not a tree where upstream converged.
    requiresWorkspaceImporterUnder: 'website/',
  },
];

/**
 * Whether an exclusion's recorded precondition holds in THIS workspace.
 *
 * An entry with no `requiresWorkspaceImporterUnder` always applies — that is the
 * default and the five unconditional entries above take it. An entry that has
 * one applies only where `pnpm-workspace.yaml` declares an importer under that
 * directory, which is read on every run rather than resolved once at scaffold
 * time: `create-gco-app add website` appends to the same `packages:` sequence,
 * so the entry arms itself the moment the shape it describes exists.
 */
export function exclusionApplies(entry, importers) {
  const prefix = entry.requiresWorkspaceImporterUnder;
  if (prefix === undefined) return true;
  const bare = prefix.replace(/\/+$/, '');
  return importers.some((importer) => importer === bare || importer.startsWith(`${bare}/`));
}

/* -------------------------------------------------------------------------- */
/* The assertions                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The catalog-boundary assertions, scoped to THIS package's own `package.json`.
 *
 * It never reads the website's manifest, and that scoping is what stops the
 * naive both-directions form firing on a website's `react: catalog:` — an Astro
 * bundle and a Hermes bundle are separate runtimes that never share an instance.
 *
 *   [1] every derived member this package declares is referenced as `catalog:expo`
 *       — AND, for every derived member `bundledNativeModules.json` does not
 *       judge, the catalog's SPEC equals the derived spec
 *   [2] every `catalog:expo` reference is derivable (no asserted members)
 *   [3] every `catalogs.expo` key is declared here (no stale entries)
 *
 * [1] COMPARES THE SPEC, NEVER THE RESOLVED VERSION, and the distinction decides
 * whether the assertion is correct or merely noisy: `expo@57.0.12` blesses
 * `babel-preset-expo: ~57.0.6`, the catalog says `~57.0.6`, and the lockfile
 * resolves 57.0.7. That is the tilde working, and the range's shape is Expo's.
 * The failure worth catching is the FLOOR going stale — Expo moving to `~57.0.8`
 * while the catalog still says `~57.0.6`, which nothing else would notice.
 *
 * THE SPEC HALF GRADES EVERY DERIVED MEMBER THAT HAS A SPEC, and in THIS project it
 * is the only gate that grades any of them. That is a statement about where this
 * file runs, so it is worth being precise about: gco-devkit carries a
 * `bundled-natives.test.ts` that holds the SCAFFOLDER'S catalog source to the
 * pinned SDK's `bundledNativeModules.json`, and it is why the versions this
 * project was born with are correct. It does not ship here. Nothing in a
 * generated project grades a catalog spec except this half, so it defers to
 * nothing and skips nothing.
 *
 * `expo-doctor` does not close the gap either, because it grades RESOLVED
 * versions: a stale tilde floor — the catalog saying `~57.0.6` where the pinned
 * SDK now blesses `~57.0.10` — resolves to a version satisfying both, so it is
 * green on exactly the drift this half exists to catch.
 *
 * The one member with nothing to compare is `@expo/html-elements`: R5 fixes
 * membership by namespace and major rather than by a spec (`entry.spec` is
 * `null`), so the major test is what holds it and moving it explicitly at the
 * next SDK bump is its control.
 */
export function boundaryFindings({ tree, catalogExpo, exclusions = BOUNDARY_EXCLUSIONS }) {
  const excluded = new Set(exclusions.map((entry) => entry.name));
  const findings = [];

  for (const [name, entry] of [...tree.members].sort(byCodeUnit)) {
    if (excluded.has(name)) continue;
    const reference = tree.declared[name];
    if (reference === undefined) continue; // derived but not declared — out of scope
    if (reference !== 'catalog:expo') {
      findings.push(
        `[1] ${name} is Expo-owned (${entry.rule}: ${entry.reason}) but is declared as ` +
          `"${reference}". Move it to catalog:expo.`,
      );
      continue;
    }
    // R5 fixes membership by namespace and major, so it produces no spec to
    // compare. EVERY OTHER DERIVED MEMBER IS GRADED HERE, including the ones
    // `bundledNativeModules.json` blesses — see the regime note above.
    if (entry.spec === null) continue;
    const catalogued = catalogExpo[name];
    if (catalogued !== entry.spec) {
      findings.push(
        `[1] ${name} is Expo-owned (${entry.rule}: ${entry.reason}) and no other gate in this ` +
          `repo versions it, so catalogs.expo must carry that spec verbatim: expected ` +
          `"${entry.spec}", found "${String(catalogued)}".`,
      );
    }
  }

  for (const [name, reference] of Object.entries(tree.declared).sort(byCodeUnit)) {
    if (reference !== 'catalog:expo' || excluded.has(name)) continue;
    if (!tree.members.has(name)) {
      findings.push(
        `[2] ${name} is referenced as catalog:expo but nothing rooted at expo@${tree.expoVersion} ` +
          'derives it (R1–R5 all miss it). catalog:expo means "the pinned Expo SDK decides this ' +
          'version"; a package the SDK does not decide belongs in catalog:mobile or catalog:.',
      );
    }
  }

  for (const name of Object.keys(catalogExpo).sort()) {
    if (excluded.has(name)) continue;
    if (tree.declared[name] === undefined) {
      findings.push(
        `[3] catalogs.expo carries "${name}" but ${tree.packageName} declares it nowhere — ` +
          'a stale entry. Delete it, or declare the package.',
      );
    }
  }

  return findings;
}

/**
 * The singleton assertion: every derived member actually installed under this
 * package resolves to exactly one version there.
 *
 * DERIVED, NOT LISTED — `fixpoint ∩ subtree`. Scoped to the mobile subtree because
 * the hazard (an invalid hook call, two native module registries) lives inside one
 * runtime: workspace-wide the assertion is red out of the box in any
 * website+mobile workspace, correctly, because the two bundles never share a
 * React instance.
 *
 * `importers` is the workspace's `packages:` list, and it is REQUIRED whenever an
 * exclusion carries a precondition — omitting it would silently disarm that entry
 * in both directions, which is a could-not-run wearing a clean result
 * (`security-scanning.md` §1), so it raises instead.
 */
export function singletonFindings({ tree, subtree, exclusions = SINGLETON_EXCLUSIONS, importers }) {
  const conditional = exclusions.filter(
    (entry) => entry.requiresWorkspaceImporterUnder !== undefined,
  );
  if (importers === undefined && conditional.length > 0) {
    throw new GateDidNotRun(
      `the singleton assertion was asked to evaluate ${String(conditional.length)} exclusion(s) ` +
        `with a workspace precondition (${conditional.map((entry) => entry.name).join(', ')}) ` +
        'without the workspace importer list — pass `importers` from ' +
        'readWorkspaceImporters(). The gate did not run rather than guessing the shape.',
    );
  }
  const excluded = new Set(
    exclusions
      .filter((entry) => exclusionApplies(entry, importers ?? []))
      .map((entry) => entry.name),
  );
  const findings = [];
  for (const [name, entry] of [...tree.members].sort(byCodeUnit)) {
    if (excluded.has(name)) continue;
    const installed = subtree.get(name);
    if (installed === undefined || installed.size <= 1) continue;
    const copies = [...installed]
      .sort(byCodeUnit)
      .map(([version, { via }]) => `${version} (via ${via})`)
      .join(', ');
    findings.push(
      `${name} is Expo-owned (${entry.rule}: ${entry.reason}) and resolves to ` +
        `${String(installed.size)} versions inside the mobile subtree: ${copies}. One derived ` +
        'member, one copy — dedupe it, or record a justified exclusion with an expiry.',
    );
  }
  return findings;
}

/**
 * The retirement checker every suppression owes (`security-scanning.md` §6).
 *
 * For each entry, the assertion is re-run WITHOUT it. If the findings are
 * unchanged the entry suppresses nothing, so it is stale — and stale is a
 * failure, named, with the reason it recorded, so nobody has to go looking for
 * which of these is still load-bearing.
 *
 * AN ENTRY WHOSE PRECONDITION DOES NOT HOLD IS NOT JUDGED, and that is the one
 * narrowing this check takes. "Upstream converged, delete me" and "this workspace
 * shape never creates the collision" are different facts that produce the same
 * observation — a suppression that suppresses nothing — and only the entry's own
 * recorded precondition can tell them apart. Judging the second as the first is
 * what makes a gate ship red in a shape nobody measured; not judging it at all
 * would hide the first. So the entry states the shape it needs, that shape is
 * read from the workspace on every run, and where it holds the full
 * suppresses-nothing test applies unchanged. Entries skipped this way are
 * returned by {@link unexercisedExclusions} so the run reports them rather than
 * passing over them silently.
 */
export function staleExclusions({ run, exclusions, importers }) {
  const live = exclusions.filter((entry) => exclusionApplies(entry, importers ?? []));
  const baseline = run(live).join('\n');
  const stale = [];
  for (const entry of live) {
    const without = run(live.filter((other) => other !== entry)).join('\n');
    if (without === baseline) {
      stale.push(
        `the exclusion for "${entry.name}" suppresses nothing and is stale — delete it. ` +
          `Its recorded expiry was: ${entry.expiry}`,
      );
    }
  }
  return stale;
}

/**
 * The entries {@link staleExclusions} did not judge, with the precondition each
 * is waiting on. Printed by the CLI: a suppression that is inert in this tree is
 * still a suppression somebody has to be able to see.
 */
export function unexercisedExclusions({ exclusions, importers }) {
  return exclusions
    .filter((entry) => !exclusionApplies(entry, importers ?? []))
    .map(
      (entry) =>
        `"${entry.name}" (inert: this workspace declares no importer under ` +
        `${String(entry.requiresWorkspaceImporterUnder)})`,
    );
}

/* -------------------------------------------------------------------------- */
/* CLI                                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Reads `catalogs.expo` out of `pnpm-workspace.yaml` without a YAML parser.
 *
 * DEPENDENCY-FREE ON PURPOSE, the same call the root maturity-gate guard makes:
 * this gate must be able to report "could not run" in a tree whose install is
 * broken, and a gate that cannot start until its own parser is installed cannot
 * do that. The block is a fixed two-level shape — `catalogs:` → `expo:` → `key:
 * 'value'` — so it is read by indentation, and anything that does not match that
 * shape raises rather than being skipped. The unit tests read the same block
 * through the real YAML parser and assert the two agree, which is what keeps this
 * honest.
 */
export function readCatalogExpo({ workspaceFile = WORKSPACE_FILE } = {}) {
  if (!existsSync(workspaceFile)) {
    throw new GateDidNotRun(
      `no ${workspaceFile} — catalogs.expo cannot be read; the gate did not run.`,
    );
  }
  const lines = readFileSync(workspaceFile, 'utf8').split('\n');
  const catalogs = lines.findIndex((line) => line === 'catalogs:');
  if (catalogs === -1) {
    throw new GateDidNotRun(
      `${workspaceFile} carries no \`catalogs:\` block — the gate did not run.`,
    );
  }
  const expoAt = lines.findIndex((line, index) => index > catalogs && /^ {2}expo:\s*$/.test(line));
  if (expoAt === -1) {
    throw new GateDidNotRun(
      `${workspaceFile} carries no \`catalogs.expo\` block — the gate did not run.`,
    );
  }
  const entries = {};
  let dedentedComment = null;
  for (let index = expoAt + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue; // a blank line does not end a YAML block
    const comment = /^\s*#/.test(line);
    // A COMMENT AT COLUMN 0 IS REFUSED RATHER THAN GUESSED. YAML lets a comment
    // sit at any column without ending anything — measured: with `# banner` at
    // column 0 between two `catalogs.expo` rows, the `yaml` package reads both.
    // Treating a column-0 comment as the block's end would therefore TRUNCATE the
    // catalog silently; skipping it leaves the block's extent depending on a line
    // whose column carries no meaning. So it is remembered, and content after one
    // raises: nothing is read past it and nothing is dropped behind it. Indented
    // comments keep being skipped wherever they sit, and the four-space test
    // below is what actually bounds `catalogs.expo` — the two-space `mobile:`
    // key that follows it ends the block on indentation, not on a comment.
    if (!/^[ \t]/.test(line)) {
      if (!comment) break;
      dedentedComment = line;
      continue;
    }
    if (dedentedComment !== null) {
      throw new GateDidNotRun(
        `${workspaceFile}:${String(index + 1)} continues catalogs.expo after a comment at ` +
          `column 0 (${dedentedComment}) — YAML keeps the block open across it and this reader ` +
          'will not guess which extent is meant. Indent the comment to the block, or move it ' +
          'below the block. The gate did not run rather than reading a truncated catalog.',
      );
    }
    if (comment) continue;
    if (!line.startsWith('    ')) break; // the block ended
    // Quoted or bare, with an optional trailing comment. A TRAILING COMMENT IS
    // NOT COSMETIC HERE: the root maturity-gate guard shipped with exactly this
    // gap and captured `'@galanov-and-co/*' # first-party` as the entry's value,
    // failing with a message that read like a security violation. Anything that
    // is not one of these shapes RAISES rather than being skipped — an entry a
    // reader cannot resolve is a failure of the run, never a smaller scope.
    //
    // THE KEY IS READ WITH THE SAME THREE ALTERNATIVES AS THE VALUE — single-quoted,
    // double-quoted, bare — and the symmetry is not tidiness. The first shape this
    // reader shipped with was `'?([^':]+)'?`, which excluded `'` from the key body but
    // not `"`, so a double-quoted key was captured WITH ITS QUOTES: `"@sentry/react-native"`
    // became a four-character-longer name that matched nothing. Both quote styles are
    // ordinary YAML and pnpm reads them identically, and any tool that rewrites this file
    // through a YAML serialiser emits the double-quoted form — so the asymmetry turned a
    // byte-for-byte equivalent workspace into two spurious findings naming packages that
    // were declared correctly all along. It errs loud rather than silent (a mangled key
    // misses no entry; it adds a phantom one), but a gate that fails on valid input is a
    // gate teams learn to override.
    //
    // THE BARE ALTERNATIVES REFUSE TO BEGIN OR END ON A QUOTE, which is what makes an
    // unterminated quote a could-not-run instead of a guess. Written as a plain
    // `[^\s#]+`, the bare branch is a silent catch-all for every quoted shape that
    // failed to close: `'~7.11.0` (no closing quote) does not match the quoted branch,
    // falls through to bare, and is captured verbatim WITH the stray quote — a value no
    // catalog ever held, read without a word of complaint. Same fail-closed reading the
    // root maturity-gate guard's `stripInlineComment` takes: a row whose quoting cannot
    // be resolved stops the run rather than resolving to something plausible.
    const match =
      /^ {4}(?:'([^']+)'|"([^"]+)"|([^\s:'"#]+))\s*:\s*(?:'([^']*)'|"([^"]*)"|([^\s#'"](?:[^\s#]*[^\s#'"])?))(?:\s+#.*)?\s*$/.exec(
        line,
      );
    if (match === null) {
      throw new GateDidNotRun(
        `${workspaceFile}:${String(index + 1)} is inside catalogs.expo but does not read as ` +
          `\`  key: value\`: ${line} — the gate did not run rather than skipping a row.`,
      );
    }
    entries[match[1] ?? match[2] ?? match[3]] = match[4] ?? match[5] ?? match[6];
  }
  if (Object.keys(entries).length === 0) {
    throw new GateDidNotRun(
      `${workspaceFile}'s catalogs.expo block is empty — the gate did not run.`,
    );
  }
  return entries;
}

/**
 * The workspace's own importer list — `pnpm-workspace.yaml`'s `packages:`
 * sequence — read with the same discipline, and for the same reason, as
 * {@link readCatalogExpo}: no parser dependency, and every shape it cannot
 * resolve raises rather than shrinking the scope.
 *
 * IT IS NOT A READ OF ANOTHER PACKAGE'S MANIFEST. The boundary assertions never
 * open the website's `package.json`, and that scoping is what stops them firing
 * on a website's `react: catalog:`. This reads only which directories the
 * workspace declares as importers, which is the fact an exclusion's
 * `requiresWorkspaceImporterUnder` rests on.
 *
 * `create-gco-app add <type>` appends to this same sequence through the `yaml`
 * package, so items may arrive quoted; all three spellings are read, and the
 * bare alternative refuses to begin or end on a quote so an unterminated one is
 * a could-not-run rather than a value no workspace ever held.
 */
export function readWorkspaceImporters({ workspaceFile = WORKSPACE_FILE } = {}) {
  if (!existsSync(workspaceFile)) {
    throw new GateDidNotRun(
      `no ${workspaceFile} — the workspace importers cannot be read; the gate did not run.`,
    );
  }
  const lines = readFileSync(workspaceFile, 'utf8').split('\n');
  const packagesAt = lines.findIndex((line) => /^packages:\s*$/.test(line));
  if (packagesAt === -1) {
    throw new GateDidNotRun(
      `${workspaceFile} carries no \`packages:\` block — the gate did not run.`,
    );
  }
  const importers = [];
  for (let index = packagesAt + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue; // a blank line does not end a YAML block
    if (/^\s*#/.test(line)) continue;
    // The sequence ends at the next mapping key. `packages:` is a top-level key,
    // so anything that is not a sequence item belongs to the block after it.
    if (!/^\s*-\s/.test(line)) break;
    const match = /^\s*-\s+(?:'([^']+)'|"([^"]+)"|([^\s#'"](?:[^\s#]*[^\s#'"])?))\s*(?:#.*)?$/.exec(
      line,
    );
    if (match === null) {
      throw new GateDidNotRun(
        `${workspaceFile}:${String(index + 1)} is inside \`packages:\` but does not read as ` +
          `\`- <path>\`: ${line} — the gate did not run rather than skipping an importer.`,
      );
    }
    importers.push(match[1] ?? match[2] ?? match[3]);
  }
  if (importers.length === 0) {
    throw new GateDidNotRun(
      `${workspaceFile}'s \`packages:\` block is empty — this gate runs from inside a workspace ` +
        'importer, so an empty list means the block was not read; the gate did not run.',
    );
  }
  return importers;
}

function main() {
  let tree;
  let subtree;
  let catalogExpo;
  let importers;
  try {
    tree = deriveExpoOwned({});
    subtree = readSubtree({ packageName: tree.packageName });
    catalogExpo = readCatalogExpo({});
    importers = readWorkspaceImporters({});
  } catch (error) {
    if (error instanceof GateDidNotRun) {
      process.stderr.write(`expo-catalog: DID NOT RUN — ${error.message}\n`);
      process.exit(2);
    }
    throw error;
  }

  const boundary = boundaryFindings({ tree, catalogExpo });
  // No `importers` here, and that is not an omission: `assertNoPreconditions`
  // guarantees this list carries none, so every entry is unconditional and
  // `live` is the whole list. Passing importers would imply a filtering step
  // that `boundaryFindings` does not perform.
  const boundaryStale = staleExclusions({
    exclusions: BOUNDARY_EXCLUSIONS,
    run: (exclusions) => boundaryFindings({ tree, catalogExpo, exclusions }),
  });
  const singletons = singletonFindings({ tree, subtree, importers });
  const singletonStale = staleExclusions({
    exclusions: SINGLETON_EXCLUSIONS,
    importers,
    run: (exclusions) => singletonFindings({ tree, subtree, exclusions, importers }),
  });
  const inert = unexercisedExclusions({ exclusions: SINGLETON_EXCLUSIONS, importers });

  const declaredMembers = Object.keys(tree.declared).filter((name) => tree.members.has(name));
  const asserted = [...tree.members.keys()].filter((name) => subtree.has(name));
  process.stdout.write(
    `expo-catalog: expo@${tree.expoVersion} · fixpoint ${String(tree.members.size)} · ` +
      `declared ∩ derived ${String(declaredMembers.length)} · catalogs.expo ` +
      `${String(Object.keys(catalogExpo).length)} · subtree ${String(subtree.size)} packages · ` +
      `singleton set ${String(asserted.length)} (${String(SINGLETON_EXCLUSIONS.length - inert.length)} ` +
      `excluded, ${String(inert.length)} inert) · importers ${String(importers.length)}\n`,
  );
  if (inert.length > 0) {
    // Reported, never silent: an exclusion this workspace shape does not exercise
    // is exempt from the staleness check, so the run has to say which ones and
    // on what precondition.
    process.stdout.write(`expo-catalog: not exercised in this workspace — ${inert.join(', ')}\n`);
  }

  const failures = [...boundary, ...boundaryStale, ...singletons, ...singletonStale];
  if (failures.length > 0) {
    for (const failure of failures) process.stderr.write(`expo-catalog: ${failure}\n`);
    process.stderr.write(
      `expo-catalog: FAILED — ${String(failures.length)} finding(s). ` +
        'See tools/expo-catalog.mjs for the derivation rules.\n',
    );
    process.exit(1);
  }
  process.stdout.write('expo-catalog: OK — boundary and singleton assertions both hold.\n');
}

// Run as a CLI, never on import — see `IS_CLI`, which the module-scope exclusion
// guard above shares so the two cannot disagree about what "running as the CLI"
// means.
if (IS_CLI) main();
