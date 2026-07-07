# React Native Mobile Template — Conceptual Design

**Status:** Decisions locked 2026-07-05 (§10) — ready for implementation planning
**Date:** 2026-07-05
**Scope:** What tooling/guardrails a new `mobile` component type in `create-gco-app` should ship with, aspect by
aspect, with options considered, recommendations, and rejected alternatives. Implementation planning is a follow-up.

---

## 1. Context & goal

The devkit scaffolds projects where every component type (frontend, worker, go) arrives with the same guardrail
dimensions pre-wired: strict typing, shared lint/format configs, layered testing with coverage gates, lefthook git
hooks, thin-caller CI workflows, release-please versioning, security scanning (OSV/Semgrep/license-check/Renovate),
OpenAPI spec-first API contracts, modulith architecture enforcement, and gco-doctor/gco-mcp integration.

The next project needs an iOS/Android app. React Native is decided. This document defines the `mobile` component
type to the same standard — matching the existing baseline dimension by dimension, deviating only where the mobile
platform forces it, and skipping things that don't pay for themselves.

Facts about the 2026 RN ecosystem below were web-verified in July 2026; adoption/performance percentages from
vendor sources are treated as directional only.

## 2. Mobile in 60 seconds (primer)

How mobile differs from everything the devkit ships today:

- **You ship signed binaries through stores, not deploys you control.** Every native release goes through Apple
  App Store / Google Play review (hours to days). There is no instant rollback — you either ship a new version or
  patch over-the-air (see below). This reshapes CI/CD and release tooling.
- **Two artifacts, always**: an iOS `.ipa` and an Android `.aab`, each with its own signing certificates.
  iOS binaries can only be compiled on macOS.
- **An RN app is a JS bundle inside a native shell.** JS/asset changes can be pushed over-the-air (OTA) without
  store review; native changes (new native modules, permissions) always require a store release.
- **Dev loop**: the Metro bundler (think: Vite dev server) serves JS to a "dev client" app running on a
  simulator/emulator or a physical device. No browser, no Docker.
- **"Staging" means TestFlight (iOS) / Internal testing track (Android)** — sandboxed store distribution channels
  for testers, not a second server environment.

## 3. Guiding principles

1. **Parity first**: reuse existing shared packages (`config-typescript`, `config-eslint`, `config-prettier`,
   `eslint-rules`, `openapi-toolkit`, root security workflows) wherever they apply unchanged.
2. **Standard over consistent**: prefer stable, widely adopted, industry-standard tooling. Consistency with
   other GCO projects is desirable, but it never justifies a less-standard choice that is harder to work with,
   adds overhead later, or carries abandonment risk if support drops.
3. **Deviate only when forced**, and record every deviation explicitly (§7).
4. **No new shared config packages up front.** The devkit delivers config to projects two ways: a published
   package projects extend (`@galanov-and-co/config-*` — one update propagates to every existing project via
   Renovate, but it's a versioned artifact to release and maintain) or a plain file in the template (free to
   maintain; existing projects don't pick up later changes). A package only pays off with multiple consumers.
   Mobile therefore *reuses* the existing shared packages (typescript/eslint/prettier) but mints no new ones:
   mobile-only config — `jest.config.js`, `metro.config.js`, the theme tokens module — ships as template
   files, the same call made for go's `.golangci.yml` (single consumer type, no extends mechanism). Extract to
   a package only when a second consumer or repeated cross-project fixes justify it. Note "lives in the
   template" describes where config is *authored*: everything here ships into each generated project and
   operates there for the app's whole lifetime — the template is a delivery vehicle, not the end consumer.
5. **Per-component config stays thin.** A project can hold several components of one type (three go
   services, two mobile apps, etc.), and per-component copies of *fat* config drift — between siblings, and against
   the template (a later-added sibling gets a newer render than its year-old neighbor). go's 93-line
   `.golangci.yml` copy accepts that cost because golangci has no extends mechanism; every mobile tool has
   one, so mobile per-app config files must be thin composition wrappers — `jest.config.js` leans on the
   `jest-expo` preset, `metro.config.js` on `expo/metro-config`, eslint/tsconfig/prettier on the shared
   packages. What legitimately remains per-app (theme tokens, coverage scoping, path aliases) is intentional
   divergence, not drift.
6. **Don't gate on things we can't run cheaply in CI** (iOS simulators, device farms) — degrade to
   documented-manual instead of building fragile automation.

## 4. Foundational decision: Expo

Everything downstream depends on this choice.

**Options**

1. **Expo with prebuild/CNG + EAS dev client (recommended).** The official React Native recommendation for new
   apps in 2026. Continuous Native Generation means native `ios/`/`android/` directories are *generated* from
   `app.config.ts` + config plugins, not hand-maintained or committed — analogous to generated code elsewhere in
   the devkit. Full native control remains available when needed. Unlocks the EAS toolchain (builds, signing,
   store submission, OTA) and `expo-doctor` health checks.
   *Cons*: some reliance on the Expo ecosystem; EAS cloud services cost money at scale (all EAS services have
   self-managed escape hatches, and the app itself is standard RN — no lock-in at the code level).
2. **Bare React Native (community CLI).** Full native-file ownership from day one.
   *Cons*: we would own Xcode projects, Gradle configs, and signing plumbing by hand; the community CLI is
   maintained but is now the minority path; no config-plugin ecosystem; strictly more ops for zero benefit at our
   scale. **Rejected.**
3. **Expo Go workflow** (running the app inside Expo's own store app).
   *Cons*: Expo has repositioned Expo Go as an educational tool only (their SDK 55 Expo Go build was stuck in
   Apple review indefinitely); cannot add native modules. **Rejected** — the template defaults to a custom dev
   client.

Non-decisions (2026 defaults, nothing to choose): **New Architecture** (the old bridge was removed in RN 0.82)
and **Hermes** JS engine.

## 5. Aspect-by-aspect design

### 5.1 Language & type safety

**Options**

1. **`tsconfig.json` extends `["@galanov-and-co/config-typescript/base.json", "expo/tsconfig.base"]`
   (recommended — composition fact-checked 2026-07 against Expo SDK 57 sources).** Array-extends is the
   frontend pattern, but the order here is the *reverse* of the frontend's, and it matters: later entries win
   per key, the two bases conflict on exactly three keys — `target`, `module` (Expo: `preserve`), `lib`
   (Expo: `["DOM","ESNext"]`) — and all three are platform keys that must stay Expo's (the naive
   strictness-last order would silently drop the `DOM` lib types and downgrade `module`). Expo's base sets
   **no strictness flags at all** (not even `strict`), so every devkit strictness option (`strict`,
   `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature`, `verbatimModuleSyntax`, …) passes through
   from our base regardless of order. Verified compatible: `verbatimModuleSyntax` is designed for exactly
   Expo's `module: "preserve"` + `moduleResolution: "bundler"` bundler-transpilation setup (Metro/Babel
   included). The template's own tsconfig adds path aliases and
   `include: ["**/*.ts", "**/*.tsx", ".expo/types/**/*.ts", "expo-env.d.ts"]` (Expo Router typed-routes
   convention). RN 0.80+ ships a "Strict TypeScript API" (types generated from RN source), which strict mode
   benefits from.
2. Expo base + inline strict flags — duplicates the shared config. **Rejected.**
3. Shared base only — misses RN-specific `jsx`/module-resolution/type settings. **Rejected.**

Scripts: `lint:tsc: tsc --noEmit`, same as frontend/worker.

### 5.2 Linting & formatting

**Options**

1. **ESLint flat config: `eslint-config-expo/flat` first, then `@galanov-and-co/config-eslint`
   (`createTsConfig`, `createTestConfig`, `prettierConfig` last) + `@galanov-and-co/eslint-rules` + jsx-a11y
   (recommended — composition fact-checked 2026-07).** `eslint-config-expo` is SDK-lockstep and flat-config
   native. Verified against SDK 57 source: it registers the `import`, `expo`, `@typescript-eslint`, `react`,
   and `react-hooks` namespaces with a *non*-type-aware TS parser; our `createTsConfig` layered after it adds
   `promise` plus the type-checked typescript-eslint presets, and its `projectService` parserOptions replace
   Expo's parser for TS files — devkit type-aware linting wins. `react-hooks` v7 (React Compiler diagnostics
   included in `recommended`) already ships inside `eslint-config-expo`: the template must **not** register it
   again — severity tweaks are rules-only overrides — and registers only namespaces Expo lacks (`promise` via
   the shared config, `local`, `jsx-a11y`).
   Composition contract (spike-verified 2026-07 against SDK 57 — this paragraph corrects the
   pre-implementation analysis): flat config throws `Cannot redefine plugin` when one namespace resolves to
   two *different module instances* — a pure reference check. Version-range dedupe to a single *physical*
   copy is **necessary but not sufficient**: even with pnpm resolving `import`/`@typescript-eslint` to one
   copy each, `eslint-config-expo`'s config objects reference plugin instances whose object identity differs
   from the shared config's ESM-default imports, so the redefine check still fires. The template therefore
   **strips the `import` and `@typescript-eslint` keys from `eslint-config-expo`'s config objects** and lets
   the shared strict config be the sole registrant of those namespaces (rule names still resolve — versions
   are identical); `react-hooks` is single-instance, expo-only, and correctly left un-re-registered.
   Additionally, **`eslint-config-expo@57`'s bundled `eslint-plugin-react`/`eslint-plugin-import` are
   incompatible with ESLint 10** — they call sourceCode APIs removed in ESLint 10 (the same breakage the
   devkit already works around by disabling `import/order` under ESLint 10) — so the **mobile package pins
   ESLint 9** while the rest of the monorepo stays on ESLint 10 (pnpm carries both majors; deviation
   recorded in §7). The related upstream failure mode — expo/expo#43820: mixed react-hooks majors →
   `Cannot redefine plugin`, fixed 2026-05 — plus acceptance-suite lint checks on scaffolds catch
   regressions in devkit CI.
   Local rules reused as-is: `test-filename-pattern` (enforces `*.unit.test.tsx` naming) and `module-boundary`
   (modulith, §5.5).
2. `@react-native/eslint-config` — the bare-CLI flavor; redundant once on Expo. **Rejected.**
3. Biome — no first-class RN support as of mid-2026 (open upstream discussion, not merged). **Rejected** —
   revisit only if the devkit ever moves to Biome globally.
4. `eslint-plugin-react-native` — last release 2023, effectively unmaintained. **Rejected.**

Prettier: bare re-export of `@galanov-and-co/config-prettier` (worker pattern — no plugins needed; there are no
`.astro` files). Stylelint: **not applicable** — RN has no CSS files to lint (see §5.7).

### 5.3 Unit & component testing

**Options**

1. **Jest (`jest-expo` preset) + React Native Testing Library (recommended).** Jest is the official, dominant
   RN test runner; `jest-expo` handles RN's native-module mocking and transform config. RNTL now ships its own
   test renderer and is the React-team-endorsed path.
   *Cons*: this is a deviation from the devkit's Vitest standard (§7) — different assertion/mocking API surface.
2. Vitest — **rejected (forced)**: no first-class RN support as of mid-2026; community shims are immature.
   Revisit at each Expo SDK upgrade; migrating later is mechanical since RNTL is runner-agnostic.
3. `react-test-renderer` — deprecated; React 19 warns on use. **Rejected** — the template must not accrue any
   usage of it.

Conventions carried over: `*.unit.test.tsx` / `*.integration.test.ts` filename-driven discovery (existing ESLint
rule enforces it), **MSW for integration tests** via `msw/native` (same interception model the frontend template
already proves with a self-test), coverage **90/90/90/90 scoped to logic** (`src/modules/**`, `src/utils/**`),
excluding generated code and Expo Router route files — mirroring the frontend precedent of scoping thresholds to
where unit coverage is meaningful instead of gaming a global number.

### 5.4 E2E testing

**Options**

1. **Maestro (recommended).** Declarative YAML flows driving the app black-box via the OS accessibility layer.
   No native build pipeline coupling, minimal setup, built-in retries; the 2026 default for new RN projects.
   Android E2E can run headless on Linux CI runners (KVM-enabled GitHub runners + emulator action). Flows live in
   `.maestro/` with a `test:e2e` script.
   *Cons*: less fine-grained synchronization with the JS thread than Detox; a new DSL (YAML) rather than
   TypeScript.
2. Detox — lowest flakiness via gray-box JS-thread sync, but heavy native-build setup and per-test maintenance;
   better suited to teams with deep existing E2E investment. **Rejected** for the template default; documented
   as the escalation path if Maestro flakiness becomes a real problem.
3. Appium — flakiest and slowest for RN specifically, highest maintenance. **Rejected.**

Scope discipline: reuse the frontend `testing.md` rule's E2E budget checklist (an E2E test must earn its place) —
ship the template with 1–2 smoke flows (app launches, primary happy path), not a suite skeleton inviting sprawl.
CI runs Android flows only; iOS E2E is documented-manual (§5.11 explains why).

### 5.5 Architecture (modulith)

Both backend types enforce domain-module boundaries (ESLint rule + architecture fitness tests that pass trivially
at zero modules). The same cheap pattern applies to mobile.

**Options**

1. **Reuse the worker approach (recommended):** `src/modules/<domain>/` with barrel-only public surface,
   `local/module-boundary` ESLint rule, plus a Jest architecture fitness test ported from the worker's vitest one
   (no circular module deps, no deep imports). Expo Router's `app/` directory stays a thin routing layer that
   only imports from module barrels — same role as go's composition root.
2. ESLint rule only, no fitness test — cheaper but loses cycle detection. **Rejected** — the port is small.
3. No architecture enforcement — **rejected**; mobile apps rot into tangled screens fastest of all frontends.

### 5.6 Navigation & app structure

**Options**

1. **Expo Router (recommended).** File-based routing built on React Navigation; deep links work automatically
   (the URL scheme is templated into `app.config.ts`); the 2026 default for Expo projects.
2. React Navigation used directly — more manual wiring for no benefit on a greenfield Expo app; still what Expo
   Router uses under the hood. **Rejected.**

### 5.7 Styling

RN has no CSS; styles are JS objects (`StyleSheet`) or a compile-to-native layer.

**Options**

1. **`StyleSheet` (built-in) (recommended).** The React Native standard: part of the framework itself, zero
   dependencies, universally documented, cannot lose ecosystem support. The template compensates for the missing
   theming layer with a small typed `src/theme/` tokens module (colors, spacing, typography, dark mode via
   `useColorScheme`) — the mobile analog of the frontend's design-token source-of-truth rule.
   *Cons*: more verbose than utility classes; no Tailwind skill transfer from the frontend.
2. NativeWind v4 — Tailwind syntax compiled at build time; aligns with the org's frontend Tailwind standard and
   is the highest-adoption RN styling library. **Kept as a per-project option, not the default**: it adds
   Babel/Metro config surface and a third-party compile layer whose maintenance we don't control, and styling
   libraries are easy to adopt incrementally but painful to remove — so the template defaults to the
   framework-native standard and lets a project opt in. - Rejected for now
3. Tamagui — powerful universal design-system compiler, but heavy, complex, high lock-in. **Rejected** (overkill).
4. Unistyles — smallest adoption of the three libraries; smaller ecosystem. **Rejected.**

### 5.8 API client & codegen

Mobile is a pure API *consumer* — the existing OpenAPI component-graph already models this: the app declares
`calls: [...]` in `packages/openapi/config.yaml` (no new "binding" concept needed; frontends work the same way).

**Options**

1. **Orval-generated TanStack Query client from the shared spec (recommended).** Reuses the exact worker
   codegen pipeline (`openapi:codegen` + snapshot drift check) but with orval's `react-query` client mode:
   generated typed hooks with caching, request dedup, and retry — semantics mobile apps genuinely need on flaky
   networks, coming from the generator rather than hand-written state code. Zod runtime validation included, same
   as the worker client.
2. Orval plain fetch client — closer to the worker's shape but pushes caching/refetch problems onto app code,
   which in practice means adding TanStack Query manually anyway. Viable, second choice.
3. Hand-rolled fetch client — contract drift, no typing guarantees. **Rejected.**

**Implementation note (locked 2026-07-07, Path B):** delivering option 1's react-query mode *over the `calls:`
component graph* required a small extension to the shared `openapi-toolkit`, which previously hardcoded the `fetch`
client for every `calls` edge (`createOrvalConfig` allowed only `zod`/`fetch`; `generate-client-codegen.ts`
hardcoded `fetch`). The toolkit now accepts a **per-component client-mode option**: a `calls` consumer may opt into
orval's `react-query` output; absent the option it stays `fetch` (frontend/worker unchanged, no behavior change).
Both locked requirements — react-query AND `calls:` graph modeling — are thus honored: mobile is a first-class
graph consumer generated on the same central codegen path, just in react-query mode. This is exposing an existing
orval capability through the toolkit wrapper, not new generator logic. **Scope:** adds `packages/openapi-toolkit`
to the effort's touched facets. (Rejected here: Path A — a bespoke local mobile codegen off the central graph;
Path C — accepting the fetch client and dropping react-query, i.e. the rejected option 2.)

Beyond server state, the template deliberately ships **no state-management library** (no Redux/zustand) — React
built-ins plus the query cache cover the scaffold; adding a store is an app-level decision, not a guardrail.

### 5.9 Env & config management

**Options**

1. **`EXPO_PUBLIC_*` env vars + `.env.example` + EAS environment variables (recommended).** Metro inlines
   `EXPO_PUBLIC_*` at build time (the 2026-recommended approach); `.env.example` documents them (existing devkit
   convention); EAS env vars (scoped per environment, with secret visibility) feed CI builds.
   **Hard rule for the docs corpus: `EXPO_PUBLIC_*` values are baked into the shipped JS bundle in plaintext —
   they are configuration, never secrets.** Runtime secrets (auth tokens) go in `expo-secure-store` (§5.15).
2. `app.config.ts` `extra` + `expo-constants` — the older indirection, superseded. **Rejected.**
3. `react-native-config` — legacy bare-RN tooling; Expo steers away from it. **Rejected.**

`app.config.ts` is an Eta template resolving app identity from existing scaffold context: display name, slug,
bundle identifier / Android package, deep-link scheme, and `version` read from `package.json` (§5.13).
**Bundle ID / Android package: `co.galanov.<projectName>.<componentName>`** (decided 2026-07-06) — a fixed
`co.galanov` reverse-DNS root (the org's owned namespace; store accounts are the org owner's per §10.2), then the
sanitized project and component names. The per-component suffix is required so sibling mobile apps in one project
get distinct IDs (§6.7); `com.` is not mandatory (any reverse-DNS root is valid on both platforms). Segments are
lowercased and stripped of non-alphanumerics so they satisfy Android's Java-package rules; the Android package is
permanent once published to Play. Editable per app; a project-level scaffold override can be added later if needed.

### 5.10 Git hooks (lefthook)

Mirror the worker shape — mobile is a TS package with the same fast checks:

- **pre-commit** (glob-scoped to the component): `format` (prettier --write), `lint-code` (eslint --fix),
  `lint-tsc`, `test-unit`.
- **pre-push**: none. Native builds and E2E are far too heavy for hooks (the go template sets this precedent by
  deferring `make quality` to pre-push; mobile's equivalent heavy work can't even run locally in seconds).
- Root `commitlint` and `gco-doctor` hooks apply automatically.

Rejected: running `expo-doctor` as a hook — it makes network calls; it belongs in CI (§5.11).

### 5.11 CI/CD — quality gates

Per-instance `mobile-<name>-ci.yml` as a thin caller of a new reusable workflow in
`gco-devkit/.github/workflows/**@v1` (existing pattern), path-filtered to the component + `packages/**`.

**Everything gate-critical runs on cheap `ubuntu-latest`:** install, `lint:all` (eslint + prettier check + tsc),
`test:unit`, `test:integration`, coverage check, and `expo-doctor` (validates Expo SDK dependency alignment —
mobile's analog of `astro check` / `go vet`). No macOS runner is needed for any of this because none of it
compiles native code.

**E2E job (Android, Maestro)** on a KVM-enabled Linux runner with an emulator, building its APK on the runner
itself via prebuild + Gradle (Android needs no macOS; free, cacheable, consumes no EAS quota):
**scheduled/nightly + manual trigger, not PR-blocking** initially. Emulator boot adds ~5–10 min and residual flakiness;
blocking every PR on it
before the suite proves itself violates the don't-overcomplicate rule. Promote to PR-blocking once stable.

**iOS E2E: deferred by default.** It requires macOS (~10× Linux minute cost on hosted runners) or a device
cloud; Maestro itself is dual-platform — the same YAML flows drive Android and the iOS Simulator (physical
iPhones aren't a supported target; simulators are). Baseline: run the flows on a Mac as a documented manual
pre-release step. Zero-cloud-cost un-defer option: register a spare Mac as a **self-hosted GitHub Actions
runner** (dedicated label) and point an iOS E2E job at it — scheduled/manual triggers only (never
fork-PR-triggered), designed non-blocking so an offline laptop never gates a release. Gating check before
committing to this: the machine must run a current macOS + Xcode (Apple chains Simulator runtimes → Xcode →
macOS version; ~50 GB disk). Release builds stay on EAS regardless — a laptop build path violates
reproducibility (§7).

### 5.12 CI/CD — build, signing & store delivery

The genuinely new dimension: producing signed binaries and getting them into stores.

**Options**

1. **EAS Build + EAS Submit (recommended).** Expo's hosted build service: manages iOS/Android signing
   credentials centrally (no certificate wrangling), builds both platforms without us maintaining macOS
   infrastructure, and submits to both stores from CI. Free tier ≈15 iOS + 15 Android builds/month; paid from
   $19/mo. Multiple sources put it at "covers 95% of cases" for small orgs.
   *Cons*: external paid service in the release path; per-build cost at scale.
2. Fastlane + GitHub Actions macOS runners — free tooling, full control; but we own certificate/provisioning
   management (`fastlane match`), macOS runner cost and upkeep, and Ruby tooling. **Rejected** as default — this
   is exactly the ops burden EAS exists to remove; documented as the self-hosted escape hatch if EAS pricing or
   policy ever becomes a problem.
3. Manual local builds — not reproducible, macOS-bound, bus-factor 1. **Rejected.**

Free-tier operating mode (the template's default posture): use EAS where it's load-bearing, spend zero quota
everywhere a practical workaround exists. Development consumes nothing (Metro streams JS into a locally built
dev client — `npx expo run:*`; native rebuilds only on SDK/native-module changes). CI quality gates are
JS-only (§5.11). CI E2E builds its Android APK on the Linux runner via prebuild + Gradle — free, no EAS quota.
Credentials management (free, unmetered) is used fully. Cloud builds are spent **only** on manual
staging/production deploys: 2–4 per release cycle against ≈15+15/month, with OTA absorbing JS-only fixes.
Submission via EAS Submit if its free allowance covers it (verify at implementation), else a Fastlane upload
step. The one discipline that keeps this sustainable: never wire cloud builds into anything automatic
(per-PR builds would burn the quota) — which coincides with the manual-only-promotion rule anyway.
Overflow playbook: build-volume spikes → `eas build --local` (a self-hosted Mac runner, §5.11, works for
this) or a one-off paid month (no lock-in); OTA past
1K MAU → pay (trivial at that success level) or flip production to store-only releases (reversible, zero code
change). Paid tiers thus become a conscious decision at real traction, not a scaling surprise.

Where EAS is load-bearing vs replaceable: dev builds, day-to-day development, and store submission all have
free local/Fastlane workarounds. The parts with no ROI-positive workaround are (a) **release builds from CI
with managed signing** — our devops rules require reproducible, auditable, manual-promotion releases, which a
laptop build violates and a self-hosted macOS+Fastlane pipeline only replaces at full ops cost; and
(b) **credential lifecycle** — centrally stored/renewed Apple certificates (expire yearly) and the Android
keystore (unrecoverable if lost). OTA's rollout/rollback machinery (§5.14) is hosted-only value on top.

Workflow shape mirrors worker/go deploys — **manual-trigger only** (the existing "manual-only production
promotion" rule): `mobile-<name>-deploy.yml` with a `staging|production` input. Staging → EAS build with
`preview` profile → internal distribution (TestFlight / Play internal track). Production → `production` profile →
`--auto-submit` to both stores. `eas.json` ships three profiles: `development` (dev client), `preview`,
`production`.

### 5.13 Versioning & release

Store versioning has two parts: the human-visible semver ("marketing version") and a monotonically increasing
build number per platform.

**Options**

1. **release-please (`node` type) for semver + EAS `autoIncrement` for build numbers (recommended).**
   release-please already versions every component from conventional commits; `app.config.ts` reads
   `package.json`'s version so the store marketing version follows automatically. `eas.json` sets
   `autoIncrement: true` so iOS `buildNumber` / Android `versionCode` bump per build with zero tooling.
   *Cons*: hybrid of two mechanisms — but each does the one thing it's good at, and no turnkey
   release-please-for-app-stores integration exists (verified: none found).
2. `semantic-release-react-native` — patches native version files directly, but imports a second release
   toolchain into a release-please shop. **Rejected.**
3. Manual version bumps — **rejected**, drift guaranteed.

### 5.14 OTA updates

OTA lets you push JS/asset fixes to installed apps in minutes instead of waiting days for store review. Without
it, every bugfix is a store release.

**Options**

1. **EAS Update, wired from day one (recommended).** `expo-updates` + channels mapped to the two deploy
   environments; `runtimeVersion` policy `appVersion` (an OTA update only reaches binaries whose native layer
   matches — the safety rail that prevents shipping JS that calls native code the installed app doesn't have).
   Supports staged rollouts and one-command rollback — the closest mobile gets to the instant rollback we're used
   to. Retro-fitting OTA later touches release flow, Sentry sourcemaps, and runtime-version policy, which is why
   it goes in now.
   *Cons*: EAS service dependency (bandwidth-metered); one more release concept to learn.
2. Self-hosting the open Expo Updates protocol — `expo-updates` (the in-app client) talks a published open
   spec, so any server implementing it works: bundles in object storage behind a CDN + a manifest endpoint
   (Expo publishes a reference implementation). We would own the upload pipeline, update signing/keys, and
   rebuilding staged rollout + rollback ourselves — the operational features that matter during incidents.
   **Rejected at our scale**; the documented exit if MAU/bandwidth pricing ever outgrows the hosted value.
3. Self-hosted CodePush — Microsoft retired the App Center service (March 2025); the OSS server means running
   our own update infrastructure. **Rejected.**
4. No OTA — simplest, but forfeits the only fast remediation path mobile has. **Rejected**, given it's cheap to
   include at scaffold time and expensive to retrofit.

Two facts that shape any server-availability thinking: `updates.url` is baked into the native binary at build
time (one URL per install — switching update servers otherwise costs a store release), and `expo-updates`
**fails soft** (server unreachable → the app launches its installed bundle; an update-server outage delays
publishing but never breaks users' apps). So "self-host with EAS as failover" is inverted — EAS is the
hardened side. The cheap future-proofing option, if ever wanted: point `updates.url` at an own-domain thin
proxy (a Worker) in front of EAS, making the backend swappable without a store release — requires a
compatibility spike first (EAS behind a custom domain is unverified) and adds an owned component to the update
path; not part of the default template.

Decided posture (§10): OTA ships wired in the template, but **store releases are the default release path**;
OTA is reserved for urgent JS-only fixes until the team opts to lean on it more. (Side effect: OTA bandwidth
stays trivially inside the free tier.)

Store-policy constraint (unchanged in 2026): OTA may only patch JS/assets and must not materially change app
behavior — this goes in the docs corpus rule.

### 5.15 Security & compliance

**Reused root-level machinery (no changes needed):** OSV-Scanner (JS deps), license-check
(`compliance:licenses` script in the mobile package.json — npm-based, works as-is), check-stale-overrides,
commitlint, non-root containers N/A.

**Adapted:**

- **Semgrep**: extend scanned paths to `mobile/**` (the template's `.semgrepignore` already reserves a
  "future domains" slot for mobile).
- **Renovate** (fact-checked 2026-07). The underlying problem: Expo SDK packages version in lockstep — since
  SDK 55 every `expo-*` package's major version equals the SDK number, and the `expo` package declares its
  react/react-native peer dependencies as literal wildcards, so the real compatibility mapping is invisible to
  npm/Renovate and lives only in Expo's own tooling (`expo install --check/--fix`, `expo-doctor`). Renovate
  has no Expo awareness and no official preset exists. The failure mode of an incompatible bump is typically a
  **runtime crash, not a build failure** — plain JS-level CI passes and the app crashes on device.
  Design — split behavior across the two Renovate configs that already exist (both the devkit repo and every
  scaffolded app extend `configs/renovate/default.json`; devkit-local rules layer on top, later rules win):
    - **Shared preset (ships to scaffolded apps): freeze the Expo-coupled set.** Disable updates for `expo`,
      `expo-*`/`@expo/*`, `react`, `react-native`, and the Expo-managed community native packages (reanimated,
      gesture-handler, screens, webview, async-storage — the SDK's `bundledNativeModules.json` is the source of
      truth). Live apps take SDK upgrades deliberately (`expo install expo@latest` → `expo install --fix` →
      `expo-doctor`) when store target-API deadlines, OSV advisories, or needed features call for it — not on
      Renovate's schedule. Optional refinement: allow patch updates within the same SDK major (unified
      versioning makes those compatible by definition). Pure-JS deps (zod, TanStack Query, test libs…) stay on
      normal Renovate cadence — only the Expo-coupled set is frozen.
    - **Devkit repo (local override): keep the template fresh.** The template's pinned versions live in a real
      `pnpm-workspace.yaml` catalog (`tools/create-gco-app/dependencies/pnpm/`), which Renovate's npm manager
      already tracks natively — no custom manager needed. The devkit `renovate.json` re-enables the Expo-coupled
      set and groups it into a single "expo-sdk" PR; the acceptance suite is the merge gate. Pass → the next
      create-gco-app release scaffolds the new SDK, so **new apps start on the latest SDK by default**; fail → a
      human finishes the template migration. This turns the ~3×/year SDK refresh from a remembered chore into a
      Renovate-prompted, CI-validated one.
    - `expo-doctor` in CI (§5.11) remains the pre-merge backstop in every generated app against version drift
      from any source — Renovate hygiene reduces noise; the CI gate is the guard.

**New, mobile-specific (docs-corpus rules + template conventions, not new tools):**

- **Secrets at rest**: `expo-secure-store` (iOS Keychain / Android Keystore) for tokens; never `AsyncStorage`,
  never `EXPO_PUBLIC_*`. Enforceable later with a small custom ESLint rule if violations appear.
- **Obfuscation**: Hermes compiles JS to bytecode by default, which is the 2026 consensus baseline protection.
  Extra JS obfuscation tooling **rejected** — only warranted for high-value-IP apps.
- **Certificate pinning**: **deferred.** Fragmented library ecosystem, real operational risk (a botched pin
  bricks the app until a store release), and our traffic is TLS to our own APIs. If a future app needs it, the
  config-plugin-based option (`@bamlab/react-native-ssl-pinning`) is the Expo-compatible path.
- **Guidance baseline**: OWASP MASVS L1 checklist summarized in the mobile security rule doc; no RN-specific
  MASVS variant exists.

### 5.16 Observability & crash reporting

Unlike servers, a crashed mobile app writes no logs anywhere we can see — without crash reporting, production
failures are invisible. This is the mobile analog of the worker's mandatory structured logging.

**Options**

1. **Sentry React Native (recommended).** Official Expo config plugin; source maps upload automatically during
   EAS Build. Best RN-specific crash attribution (JS + native stacks). Free tier sufficient to start.
   *Gotcha to wire into the template*: source-map upload for **EAS Update** bundles is *not* automatic — the
   upload script goes into the update/deploy workflow from day one, or OTA'd code becomes unsymbolicated.
2. Firebase Crashlytics — free/unlimited, but reports RN JS errors as generic native crashes without proper
   stack traces; weak fit. **Rejected.**
3. Bugsnag — competent, but key features paywalled. **Rejected.**
4. None — **rejected** (flying blind).

No `workers-logging` analog: in-app structured logging has no aggregation target; Sentry breadcrumbs plus dev
console cover the need. Product analytics is a product decision, out of template scope.

Decision (2026-07, stack-wide): Sentry adopted for code health across **all** platforms (mobile, workers, go).
Full strategy — layers, conventions, alerting split, rollout phases — lives in
[`../20260705-observability-strategy/strategy.md`](../20260705-observability-strategy/strategy.md); nothing
there blocks the mobile template.

### 5.17 Local dev experience & monorepo integration

- **First compose-opt-out component.** Metro and simulators don't containerize; the mobile app gets no
  `compose.yaml` service (the updater switch already supports absent cases). Instead the app *consumes* the
  local stack: dev API base URL points at the compose Traefik endpoint. Physical devices can't resolve
  `localhost` — the `.env.example` documents using the machine's LAN IP or the dev-client tunnel.
- **pnpm workspace member** (standard `mobile/<name>` package). Known friction: Metro needs explicit symlink
  config for pnpm's store. Expo's Metro config has built-in monorepo support in 2026, but the template ships a
  pre-wired `metro.config.js` — this is exactly the kind of sharp edge the devkit exists to pre-solve.
- **Scripts**: standard names (`format:*`, `lint:*`, `test:unit`, `test:integration`, `test:e2e`,
  `quality:local`, `compliance:licenses`) plus mobile-specific `dev` (expo start), `prebuild:check`,
  `build:dev-client`.
- **Developer prerequisites** (documented in the how-to, not automated): Xcode + iOS simulator (macOS only),
  Android Studio + emulator, Maestro CLI, EAS CLI login. An onboarding how-to doc replaces the "docker compose
  up and go" story — this is irreducible mobile complexity.

### 5.18 Docs, AI tooling & gco-doctor

- **New `mobile/` scope in `docs/gco/rules/`** (the corpus already scopes by platform: `frontend/`, `go/`,
  `workers/`): `tech-stack.md`, `code-quality.md`, `testing.md`, `security.md` as rule docs; the store
  release / OTA publish+rollback / SDK-upgrade procedures go under `how-to/mobile/` (procedural content is
  how-to, not rule). Served automatically via gco-mcp `projectGuide()`.
- **Corpus updates follow [`documentation.md`](../../../gco/rules/documentation.md) strictly — lean and
  concise.** Rule files contain only directives/constraints/thresholds: no background, no rationale, no
  restating what template configs already codify (the config is the source of truth — e.g. the ESLint ruleset
  is not described in prose). Create a mobile doc only where mobile adds non-obvious, cross-cutting, stable
  directives beyond the project-wide rules; when in doubt, don't. Every doc carries frontmatter `description`
  (the MCP catalog is built from it) and an `INDEX.md` update lands in the same change. The options/rationale
  analysis in *this* planning doc stays here — none of it migrates into the corpus.
- **gco-doctor**: extend existing rules to mobile — `scaffold` flags placeholder bundle IDs / EAS project IDs;
  `assets` hash-checks placeholder app icon/splash (same mechanism as frontend favicon checks); its `docs`
  rule already validates doc conventions and will cover the new mobile docs automatically.
- **CLAUDE.md/AGENTS.md, `.claude/settings.json`**: root-level, apply as-is; no mobile-specific changes.

## 6. Parity matrix

| Dimension         | Existing baseline (frontend/worker/go)           | Mobile answer                                                  |
|-------------------|--------------------------------------------------|----------------------------------------------------------------|
| Type safety       | shared `config-typescript` via extends           | same, layered over `expo/tsconfig.base`                        |
| Lint/format       | `config-eslint` compose + local rules + prettier | same + `eslint-config-expo/flat` + react-hooks latest          |
| Unit tests        | Vitest, 90% scoped coverage, filename rules      | **Jest**+RNTL (forced), same coverage scoping & filename rules |
| Integration tests | Vitest + MSW                                     | Jest + `msw/native`                                            |
| E2E               | Playwright vs compose stack                      | Maestro flows vs dev build (Android in CI)                     |
| VRT               | Playwright + pinned Docker runner                | **deferred** (no equivalent maturity)                          |
| Architecture      | modulith: ESLint rule + fitness tests            | same (rule + Jest port of fitness test)                        |
| API contract      | OpenAPI spec-first, orval/oapi-codegen           | same spec, orval react-query client, `calls:` in config.yaml   |
| Git hooks         | lefthook per-component                           | worker-shaped pre-commit set                                   |
| CI                | thin callers → reusable workflows @v1            | same pattern, all gates on Linux                               |
| Deploy            | manual-only staging/production workflows         | same shape → EAS Build/Submit                                  |
| Versioning        | release-please per component                     | release-please + EAS autoIncrement                             |
| Security          | OSV, Semgrep, license-check, Renovate            | same + Expo-SDK Renovate grouping + secure-store rules         |
| Observability     | workers-logging / OTel+slog                      | Sentry (crash reporting)                                       |
| Local dev         | Docker compose + Traefik                         | compose opt-out; Metro + simulators, consumes stack            |
| Docs/AI           | gco-mcp, gco-doctor, docs corpus                 | same + `mobile/` rules scope + doctor checks                   |

## 7. Explicit deviations from devkit standards

1. **Jest instead of Vitest** — forced by the ecosystem (no RN support in Vitest). Contained to the mobile
   package; conventions (filenames, coverage scoping, MSW) stay identical.
2. **Not in Docker Compose** — platform-inherent; mobile consumes the stack instead of joining it.
3. **Build/deploy leaves GitHub Actions** — binaries build on EAS infrastructure rather than repo-owned runners.
   Fastlane+GHA documented as the exit path.
4. **A paid third-party service (EAS) sits in the release path** — accepted trade against owning macOS
   infrastructure and signing operations.
5. **Quality gates can't cover the full artifact in CI** — iOS E2E and on-device verification are
   documented-manual steps, not automated gates.
6. **Mobile pins ESLint 9 while the rest of the monorepo runs ESLint 10** — forced by `eslint-config-expo@57`,
   whose bundled `eslint-plugin-react`/`eslint-plugin-import` call APIs removed in ESLint 10. pnpm carries both
   majors side by side; the mobile package's `eslint@9` pin rides the Expo-SDK Renovate freeze group (§5.15),
   not the general JS-dep cadence. Revisit when a future Expo SDK ships ESLint-10 support. (Spike-verified
   2026-07; mechanism in §5.2.)

## 8. Rejected & deferred — summary

| Item                                          | Verdict                    | Reason                                                                                                        |
|-----------------------------------------------|----------------------------|---------------------------------------------------------------------------------------------------------------|
| Bare RN / community CLI                       | Rejected                   | Minority path; all-manual native + signing ops for no benefit                                                 |
| Expo Go workflow                              | Rejected                   | Repositioned by Expo as educational-only; no native modules                                                   |
| Vitest for RN                                 | Rejected (revisit)         | No RN support mid-2026                                                                                        |
| `react-test-renderer`                         | Rejected                   | Deprecated by React 19                                                                                        |
| Detox                                         | Rejected (escalation path) | Setup/maintenance weight vs Maestro                                                                           |
| Appium                                        | Rejected                   | Flaky/slow for RN                                                                                             |
| Biome                                         | Rejected (revisit)         | No first-class RN support                                                                                     |
| `eslint-plugin-react-native`                  | Rejected                   | Unmaintained since 2023                                                                                       |
| NativeWind                                    | Option (per-project)       | Standard-first: default is built-in `StyleSheet`; opt in where Tailwind parity is worth the extra build layer |
| Tamagui / Unistyles                           | Rejected                   | Overkill / low adoption                                                                                       |
| `react-native-config`, `expo-constants` extra | Rejected                   | Superseded by `EXPO_PUBLIC_*` + EAS env                                                                       |
| Fastlane + macOS runners                      | Rejected (escape hatch)    | Signing + runner ops burden                                                                                   |
| `semantic-release-react-native`               | Rejected                   | Second release toolchain alongside release-please                                                             |
| Self-hosted CodePush                          | Rejected                   | Hosted service retired 2025; own-infra burden                                                                 |
| Crashlytics / Bugsnag                         | Rejected                   | RN attribution weakness / paywalled features                                                                  |
| JS obfuscation tooling                        | Rejected                   | Hermes bytecode adequate baseline                                                                             |
| Certificate pinning                           | Deferred                   | Operational risk > threat model; config-plugin path exists                                                    |
| VRT / screenshot testing                      | Deferred                   | No mature pinned-renderer equivalent; Maestro screenshots possible later                                      |
| Storybook RN                                  | Deferred                   | Mature (v10) but not a guardrail; add per-project if design-system work warrants                              |
| State-management library                      | Deferred                   | Query cache + React built-ins suffice at scaffold time                                                        |
| App-size budget gate                          | Deferred                   | Monitor via EAS build output first; gate once a baseline exists                                               |
| iOS E2E in CI                                 | Deferred                   | macOS runner cost; flows are portable when revisited                                                          |
| Push notifications, analytics                 | Out of scope               | Product features, not template guardrails                                                                     |

## 9. create-gco-app integration (structural sketch)

Extension points confirmed against the current codebase; no architectural changes required:

- `Component['type']` union + `COMPONENT_TYPES` + `--mobile <name>` flag + multiselect entry + shell completion.
- `templates/components/mobile/` subtree; path convention `mobile/<name>`.
- `bindableDbType('mobile') → none` (like frontend); API consumption modeled via existing openapi `calls:`.
- Updaters: workspace (join), compose (no-op case), lefthook (`buildMobileHooks`), release-please (`node`),
  workflows (per-instance `ci.yml.eta` + per-type `deploy.yml.eta` under `templates/.github/workflows/mobile/`).
- New reusable CI workflow in `gco-devkit/.github/workflows/common/` (auto-published, zero release-config
  changes beyond the standard manifest entry if anything new is packaged).
- Acceptance-suite additions — per
  [`update-acceptance-suite.md`](../../prompts/update-acceptance-suite.md): every emitted check gets
  Phase 2 + no-op proof + Phase 3; cost matched to coverage, no tests for their own sake.

  | Suite piece              | Addition                                                                                                                                                                                                                                                                                                                                                                                |
  |--------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
  | `scenarios.ts`           | `mobile-only` scenario (absence shapes: no compose service, no openapi package); mobile ×2 in `full-multi-stack` (per-instance CI workflows, hooks, distinct bundle IDs — §6.7 assertions)                                                                                                                                                                                              |
  | T1 (all scenarios, free) | compose opt-out, lefthook glob sanity, per-instance `mobile-<name>-ci.yml` mapping, release-please entries, workspace membership, app-identity substitution (bundle ID from org/project)                                                                                                                                                                                                |
  | T2 (shared scaffolds)    | `workItemsFor()` row: install + `tsc --noEmit` — the empirical backstop for the §5.1 tsconfig composition; Phase 3: one-line type-error mutation. (tsc lives here only — not duplicated in T3)                                                                                                                                                                                          |
  | T3 `t3-mobile-checks`    | `format:check`, `lint:code` (no-op proof: >0 files linted — also proves the §5.2 ESLint composition loads without plugin collisions), `test:unit` (Jest — needs a new Jest-output counter in `harness/t3.ts`; existing helpers are Vitest-shaped; architecture fitness test rides along); Phase 3 mutations in `t3-mutations.ts`: lint violation, failing test, test-filename violation |
  | T3 lefthook              | 4 mobile pre-commit hooks × the §6.5 protocol (clean / violating / non-matching-skip, fixable-restage for the two `--fix` hooks), on BOTH create and add paths                                                                                                                                                                                                                          |
  | CI mapping               | §6.6 script mapping picks mobile up automatically; verify `t3-ci-execution` covers the new steps                                                                                                                                                                                                                                                                                        |

  Deliberately outside the suite (§6.4 discipline — each exemption written down, never silently skipped):
  `expo-doctor` (network-dependent registry checks — capability-gate or exempt like `osv-scan`; decide at
  implementation); native builds (external service + macOS host — proven in the generated project's own
  deploy workflow); Maestro E2E (needs an emulator; no pinned-container path like VRT has — proven in the
  generated project's nightly E2E job); store submission / OTA publish (external services). Non-goals:
  no acceptance duplication of scaffolder unit tests (file-rendering correctness stays in unit tests), and
  `full-multi-stack` is not shrunk to offset the Expo install cost it gains — it's the superset on purpose.

## 10. Decisions (resolved 2026-07-05)

1. **EAS dependency — accepted.** Operate in the free-tier mode (§5.12): extract maximum value from the free
   tier without building high-maintenance workarounds; moving to a paid tier later is an acceptable outcome,
   not something to engineer around.
2. **Store accounts** — Apple Developer Program ($99/yr) and Google Play Console ($25 one-time) are owned
   personally by the org owner (agalanov).
3. **OTA (EAS Update) — stays in the default template, but store releases are the default release path.**
   OTA is the urgent-JS-fix lane, leaned on more only when the team chooses to (§5.14).
4. **Android E2E cadence — nightly + manual trigger**; promote to PR-blocking only once the suite proves
   stable (§5.11). iOS E2E per §5.11: manual pre-release runs on a Mac, with the self-hosted-runner option
   as the later upgrade.
