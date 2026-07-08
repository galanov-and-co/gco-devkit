- check missing testing fixtures from the tmp docs
- a11y vacuous state (if it doesn't fail on negative scenario how can we say that phase 2 is successfully done?)
- rerun full review to ensure that all key validations are covered and ensured as funcitonal
- automatically update gco packages version in scaffold as they're updated in devkit repo

- review CI workflows introduced for devkit and how CI looks like
- explore introducing consolidated doctor check for devkit similar to how we did it for gco apps
- explore whether renovate can run on internal packages to avoid separate sync scripts

mobile / RN template follow-ups:
- mobile iOS E2E: run Maestro flows on macOS (simulator) or a self-hosted mac runner — deferred by design (§5.11), currently documented-manual only
- run the full non-mobile T3 acceptance under docker (frontend/worker/e2e + compose checks are capability-gated off when the daemon is down)
- fix chronic PR CI (`ci.yml` Build & Test is red on every PR): provide `NODE_AUTH_TOKEN` so `cli.e2e`'s temp-project install can auth to GitHub Packages; raise the `add.integration` 5000ms timeout / reduce vitest parallelism
- widen the shared eslint `test-filename-pattern` DEFAULT_PATTERN to include `tsx`/`jsx` so React component types get it for free (drop mobile's per-config override)
- renovate: migrate the `customManagers` `fileMatch` → `managerFilePatterns` (pre-existing deprecation warning)
- mobile first-app manual setup + account-gated verification (Expo/Sentry/store accounts, EAS init, eas build --local, Sentry DSN, live deploy) — runbook + checklist in docs/devkit/mobile-first-app-manual-setup.md

pre-existing failures surfaced by the full docker acceptance run (not mobile-related):
- frontend template `scripts/performance/performance-budgets-parser.ts` fails `format:check` (prettier) — a shipped frontend file was never prettier-clean; the docker-gated T3 format check only just exercised it
- e2e live-smoke `docker compose up` fails: `d1-migrate-audit` container exits 1 — D1 migration/compose issue, unrelated to any component template change

pnpm -C tools/create-gco-app test:acceptance \
--reporter=verbose --reporter=json --outputFile=/tmp/t3.json \
2>&1 | tee /tmp/t3-full.log