---
description: "How to upgrade the Expo SDK in a mobile app and in the devkit template."
---
# Mobile SDK Upgrade How-To

**Last Updated:** 2026-07-07
**Rule:** [Mobile Tech Stack](../../rules/mobile/tech-stack.md)
**Rule:** [Mobile Security](../../rules/mobile/security.md)

---

Expo SDK packages move in lockstep, so upgrade them as one deliberate step — never piecemeal. Renovate freezes
the Expo-coupled `catalog:mobile` set in scaffolded apps; take the bump when a store target-API deadline, an OSV
advisory, or a needed feature calls for it.

## Upgrade an app

1. From the mobile package, bump the SDK: `pnpm exec expo install expo@latest`.
2. Align every SDK-coupled dependency: `pnpm exec expo install --fix`.
3. Verify: `pnpm dlx expo-doctor`.
4. Re-sync the jest-expo `transformIgnorePatterns` mirror in `jest.base.config.cjs` — it hand-copies jest-expo's
   default allow-list, so re-check it against the new jest-expo and re-add any custom entries (e.g. MSW).
5. Run `quality:local`; fix breakages before merging.

## Upgrade the devkit template

The template's pins live in `tools/create-gco-app/dependencies/pnpm/pnpm-workspace.yaml` (`catalog:mobile`).
Renovate re-enables the frozen set here and opens a single grouped `expo-sdk` PR; the acceptance suite is the
merge gate. Green merges → the next `create-gco-app` release scaffolds the new SDK. Red → finish the template
migration by hand (repeat the app steps above against the template) before merging.

## ESLint pin

The mobile package pins ESLint 9. Keep it there until `eslint-config-expo` stops calling sourceCode APIs removed
in ESLint 10; do not let the SDK bump raise ESLint to 10.
