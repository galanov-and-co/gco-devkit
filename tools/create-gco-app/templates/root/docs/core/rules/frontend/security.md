---
description: "Frontend security rules for CSP, dependencies, and auth"
---
# Frontend Security Rules

**Last Updated:** 2026-03-28

---

## 1. Security Layers and Entrypoints

| Tool / Process             | Security Responsibility                       | Source Code File / Entrypoint                                                                        |
|----------------------------|-----------------------------------------------|------------------------------------------------------------------------------------------------------|
| Semgrep                    | Static code vulnerability and secret scanning | `.github/workflows/semgrep.yml`, `.semgrepignore`                                                    |
| OSV-Scanner                | Dependency vulnerability scanning             | `.github/workflows/osv-scan.yml`, `osv-scanner.toml`                                                 |
| Renovate                   | Automated dependency update PR creation       | `renovate.json`, `.github/workflows/renovate.yml`                                                    |
| Emergency `pnpm.overrides` | Immediate CVE mitigation                      | `package.json` (root `pnpm.overrides`)                                                               |
| PR security gates          | Merge blocking on failed security checks      | `.github/workflows/semgrep.yml`, `.github/workflows/osv-scan.yml`, GitHub branch protection settings |

---

## 2. Semgrep

Run Semgrep on all frontend code before merge. Config: `.github/workflows/semgrep.yml`, `.semgrepignore`.

---

## 3. OSV-Scanner

Run OSV-Scanner on dependency manifests and lockfiles before merge. Config: `.github/workflows/osv-scan.yml`,
`osv-scanner.toml`.

Suppressions require both `id` and `reason` in `osv-scanner.toml`.

---

## 4. Renovate

Keep dependencies updated via self-hosted Renovate. Config: `renovate.json`, runner workflow:
`.github/workflows/renovate.yml`.

---

## 5. Emergency Vulnerability Overrides Rule

Emergency CVE mitigation uses temporary root-level `pnpm.overrides` until normal dependency updates are merged.

| Phase      | Action                                         | Source Code File / Entrypoint     | Exit Criteria                     |
|------------|------------------------------------------------|-----------------------------------|-----------------------------------|
| Immediate  | Add override to force patched version          | `package.json` (`pnpm.overrides`) | Lockfile resolves patched version |
| Short-term | Accept proper update PR (typically Renovate)   | Renovate PR + `pnpm-lock.yaml`    | Proper update merged              |
| Long-term  | Remove temporary override                      | `package.json` (`pnpm.overrides`) | No emergency overrides remain     |

Use `pnpm why <package-name>` to validate how the patched package is resolved before and after cleanup.

---
