---
description: "Mobile technology stack, Expo/React Native framework, and mobile tooling choices"
---
# Mobile Tech Stack

**Last Updated:** 2026-07-07
**How-To:** [Dev Setup](../../how-to/mobile/dev-setup.md) — toolchain onboarding
**How-To:** [SDK Upgrade](../../how-to/mobile/sdk-upgrade.md) — Expo SDK bump procedure

---

Project-level constraints are defined in [Project Tech Stack](../tech-stack.md). Expo SDK and native-coupled
versions are pinned in `pnpm-workspace.yaml` `catalog:mobile` — that catalog is the source of truth; do not
restate versions here.

---

## 1. Framework

| Tool                   | Role                                                        |
|------------------------|-------------------------------------------------------------|
| Expo (managed + CNG)   | React Native app framework; native projects are generated   |
| expo-router            | File-based routing under `src/app/`                         |
| React Native + Hermes  | UI runtime; Hermes bytecode is the shipped engine           |

- `ios/` and `android/` are Continuous Native Generation output — never commit them, never hand-edit them.
- Ship no state-management library. Use React built-ins plus the TanStack Query cache; adding a store is an
  app-level decision, not a template default.

---

## 2. Deviations From Project Defaults

| Dimension | Project default        | Mobile                                                          |
|-----------|------------------------|-----------------------------------------------------------------|
| Testing   | Vitest                 | Jest + React Native Testing Library (Vitest has no RN support)  |
| Local dev | Docker Compose service | Not a Compose service; consumes the stack over the LAN          |
| Deploy    | Repo-owned CI runners  | Binaries build on EAS; store delivery via EAS Submit            |

---

## 3. API Client

Mobile is an API consumer. Declare each consumed surface under `calls` in `packages/openapi/config.yaml` with
`clientMode: react-query`; the root `pnpm openapi:codegen` generates the client.

- Generated TanStack Query hooks land in `src/generated/clients/{component-name}/` and MUST be committed.
- Do not hand-edit generated clients; do not add a local Orval config or per-package codegen script.

---

## 4. Observability

Sentry (`@sentry/react-native`) is the crash-reporting sink. The Expo config plugin uploads source maps on EAS
Build; the OTA deploy job MUST upload EAS Update source maps explicitly.
