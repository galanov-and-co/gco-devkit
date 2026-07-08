---
description: "One-time, account-gated manual actions to bring up the first mobile (Expo/React Native) app — the steps create-gco-app cannot automate."
---

# Mobile — First App Manual Setup & Verification

**Last Updated:** 2026-07-08
**Related:** [dev-setup](../gco/how-to/mobile/dev-setup.md) (per-developer tooling), [release](../gco/how-to/mobile/release.md) (store release + OTA), [react-native plan §9](./planning/20260705-react-native-template/plan.md)

---

## When to use

`create-gco-app` scaffolds the mobile component fully wired, but a handful of actions **require external accounts,
interactive logins, or store credentials** and therefore cannot be automated. Do these once, by hand, when bringing
up the **first** mobile app (and the per-app subset — EAS init, Sentry, store apps — for each additional app).

This is the manual counterpart to the automated scaffold. Everything here is what a devkit-less checklist called
"Phase 9" — the account-gated verification.

## 0. Accounts to have ready (one-time)

| Account | Cost | Needed for |
|---------|------|------------|
| **Expo** | free | EAS build / submit / update (OTA) |
| **Sentry** | free tier | crash reporting |
| **Apple Developer Program** | $99/yr | iOS store submission — *only when actually shipping iOS* |
| **Google Play Console** | $25 one-time | Android store submission — *only when actually shipping Android* |

Store accounts are owned personally by the org owner (agalanov). Skip Apple/Google until you're ready to ship a
real build; steps A–E below need only Expo + Sentry.

> The `mobile` type lives on the create-gco-app branch/release that introduced it. To bootstrap before that release
> is published, scaffold from the local build (`pnpm -C tools/create-gco-app scaffold:dev --components mobile:app`);
> otherwise scaffold with the published CLI. The steps are identical either way. Run them from `<project>/mobile/<app>`.

## A. Local toolchain sanity (no accounts)

Confirm a real machine agrees with CI (per-developer tooling — Xcode / Android Studio / Maestro — is in
[dev-setup](../gco/how-to/mobile/dev-setup.md)):

```bash
pnpm install
pnpm lint:all && pnpm test:unit
```

## B. EAS wiring (needs an Expo login)

```bash
npm i -g eas-cli
eas login
eas init                # creates/links the EAS project and writes projectId — clears the
                        # REPLACE_WITH_EAS_PROJECT_ID placeholder gco-doctor flags in app.config.ts
eas update:configure    # sets up the OTA update channels
pnpm dlx expo-doctor    # Expo SDK / dependency alignment — the CI gate, run live here
```

## C. Local dev build — the key `eas.json` check

```bash
eas build --profile development --local --platform android
```

Verifies `eas.json` + the credential-free local build path. (Android builds locally on macOS/Linux; a local **iOS**
build needs macOS + Xcode.)

## D. EAS Submit free-tier allowance — record the outcome

Check whether your Expo account includes **EAS Submit** in the free tier.
- **Covered** → keep EAS Submit (the default in `deploy.yml`).
- **Not covered** → wire the documented Fastlane upload fallback instead.

Record the answer (it resolves an open item from the design, §5.12).

## E. Sentry (crash reporting)

1. Create a Sentry project (platform: React Native); note the **DSN**, **org slug**, **project slug**, and an **auth token**.
2. Set `EXPO_PUBLIC_SENTRY_DSN` (in `.env` locally / EAS environment variables for builds).
3. Replace `REPLACE_WITH_SENTRY_ORG` / `REPLACE_WITH_SENTRY_PROJECT` in `app.config.ts` with the real slugs.
4. Verify: run the app with the DSN **set** → an event reaches Sentry. (DSN **unset** = no Sentry network is already
   guaranteed by the template and unit-proven — no action needed.)

## F. Store submission + live deploy (only when shipping)

1. Create the App Store Connect app (Apple) and the Play Console app (Google).
2. Add GitHub repo secrets: `EXPO_TOKEN`, `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` (store credentials are
   managed by EAS).
3. Trigger `mobile-<app>-deploy.yml` via manual dispatch → **staging** first (preview build + internal distribution /
   TestFlight), then **production**. Store-first is the default; OTA is an explicit opt-in input. See
   [release](../gco/how-to/mobile/release.md) for the full release + OTA + rollback procedure.

## Verification checklist

- [ ] A — `lint:all` + `test:unit` pass locally
- [ ] B — `eas login` + `eas init` + `eas update:configure` done; `expo-doctor` clean; EAS projectId placeholder gone
- [ ] C — `eas build --profile development --local --platform android` succeeds
- [ ] D — EAS Submit free-tier allowance checked + recorded (keep EAS Submit / wire Fastlane)
- [ ] E — Sentry DSN set; a real event received; org/project placeholders replaced
- [ ] F — (when shipping) store apps created, secrets set, staging deploy run
- [ ] gco-doctor passes on the configured app (no remaining `REPLACE_WITH_*` / placeholder-asset flags; replace the
      placeholder `icon.png` / `splash-icon.png`)
