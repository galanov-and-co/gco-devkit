---
description: "How to ship a mobile store release, publish an OTA update, and roll back."
---
# Mobile Release How-To

**Last Updated:** 2026-07-07
**Rule:** [Mobile Tech Stack](../../rules/mobile/tech-stack.md)

---

Releases run through the manual `Mobile - Deploy` workflow (`.github/workflows/mobile-deploy.yml`), dispatched
from the GitHub Actions UI. Store release is the default path; OTA is the opt-in lane for urgent JS/asset-only
fixes. Prerequisite secrets: `EXPO_TOKEN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT`.

## Store release (default)

1. Land the release-please version bump on `main` (this creates the marketing-version tag).
2. Run **Mobile - Deploy** with `service-path` (e.g. `mobile/app`), `environment`, and `version` matching the
   tag. Leave `publish-ota` unchecked.
3. The job runs `eas build` on EAS; `production` also passes `--auto-submit` to both stores. `staging` builds the
   `preview` profile for internal distribution.
4. Confirm the Sentry release was created for the deployed version.

## OTA update (urgent JS/asset-only fix)

Use only when the change touches JS/assets and does not alter native code or app behavior in a store-policy-
relevant way.

1. Run **Mobile - Deploy** with the same inputs, `publish-ota` **checked**.
2. The job runs `eas update --channel <environment>` and then uploads EAS Update source maps to Sentry.
3. Only binaries whose `runtimeVersion` (appVersion policy) matches receive the update.

## Rollback

- **OTA:** updates are forward-only — `git revert` the offending change and re-run the OTA deploy so the newest
  matching update supersedes it. To force devices back to the shipped binary, run
  `eas update:roll-back-to-embedded --channel <environment>`.
- **Store build:** stores offer no instant rollback — submit a previous known-good build (or a forward fix) via
  a new store release, and ship an OTA revert first if the fix is JS-only.
