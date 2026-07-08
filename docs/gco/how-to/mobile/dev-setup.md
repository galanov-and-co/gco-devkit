---
description: "How to set up the local toolchain to build and run a mobile app."
---
# Mobile Dev Setup How-To

**Last Updated:** 2026-07-07
**Rule:** [Mobile Tech Stack](../../rules/mobile/tech-stack.md)

---

Mobile does not run in Docker Compose — install a native toolchain per developer machine.

## Prerequisites

| Tool                              | Purpose                                  | Platform     |
|-----------------------------------|------------------------------------------|--------------|
| Xcode + iOS Simulator             | iOS builds and simulator                 | macOS only   |
| Android Studio + an AVD emulator  | Android builds and emulator              | all          |
| Maestro CLI                       | E2E flows (`pnpm test:e2e`)              | all          |
| EAS CLI (`eas login`)             | Cloud builds, submits, and OTA updates   | all          |

Node and pnpm follow the repo root; run all mobile commands from the app directory (`mobile/<name>/`).

## Run the app

1. Install: `pnpm install` (repo root).
2. Start Metro: `pnpm dev` (`expo start`), then open on a simulator/emulator (`pnpm ios` / `pnpm android`).
3. For native modules not in Expo Go, build a dev client from the `development` profile in `eas.json`
   (`eas build --profile development`, or `pnpm exec expo run:ios` / `run:android` for a local build).

## Reach the local backend

The device/emulator cannot resolve `localhost` to your machine. Point API calls at the machine's LAN IP (or a
tunnel) via `EXPO_PUBLIC_*`, as documented in the app's `.env.example`.
