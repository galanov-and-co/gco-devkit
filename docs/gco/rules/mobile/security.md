---
description: "Mobile secrets handling, obfuscation baseline, and dependency governance rules"
---
# Mobile Security Rules

**Last Updated:** 2026-07-07
**How-To:** [SDK Upgrade](../../how-to/mobile/sdk-upgrade.md) — deliberate Expo SDK bump flow

---

## 1. Secrets at Rest

- Store runtime secrets (auth tokens, session material) in `expo-secure-store` (iOS Keychain / Android Keystore).
- Never store secrets in `AsyncStorage`.
- Never place secrets in `EXPO_PUBLIC_*` variables.

---

## 2. Public Config vs Secrets

- `EXPO_PUBLIC_*` values are inlined into the shipped JS bundle in plaintext; treat them as public configuration,
  never as secrets.

---

## 3. Obfuscation

- Hermes bytecode is the accepted baseline protection; do not add additional JS obfuscation tooling.
- Certificate pinning is deferred; if a specific app requires it, use a config-plugin-based approach.

---

## 4. Baseline

- Meet OWASP MASVS L1.

---

## 5. Dependency Governance

- Project-wide OSV, Semgrep, license-check, and Renovate apply unchanged; mobile paths are in Semgrep scope.
- The Expo-coupled `catalog:mobile` set is frozen in Renovate; take SDK upgrades deliberately, never on
  Renovate's schedule.
