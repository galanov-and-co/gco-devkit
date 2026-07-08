# Observability Strategy — Logging, Monitoring, Alerting (Stack-Wide)

**Status:** Adopted direction, rollout in phases (decided 2026-07-05)
**Scope:** All GCO project components — Go services, Cloudflare Workers, React Native mobile apps.
**Related:** RN template design §5.16 (`../20260705-react-native-template/design.md`), which drove this decision.

---

## 1. Principles

1. **Two layers, only one unified.** *Code health* (errors, crashes, releases) is consolidated in one tool
   across all platforms. *Operational telemetry* (metrics, log aggregation, dashboards) stays platform-native
   for now, with a pre-wired upgrade path. Instrumentation is always platform-optimal; consolidation happens
   at the aggregation layer, never by forcing one SDK everywhere.
2. **Loggers don't change.** `slog` (Go), `@galanov-and-co/workers-logging` (Workers), `console.*`/breadcrumbs
   (mobile) stay as they are. Observability tooling hooks into error paths; it does not replace logging.
3. **Off by default locally.** Unset DSN/endpoint = disabled. Local dev, CI, and acceptance tests run with
   zero observability config and zero network calls.
4. **Free-tier first.** Sentry free tier + Cloudflare-included observability + (later) Grafana Cloud free
   tier ≈ $0 until real traffic. Paid tiers are a conscious decision at traction, not a scaling surprise.

## 2. The stack at a glance

| | Emit (unchanged) | Read logs | Code health | Behavior monitoring / alerting |
|---|---|---|---|---|
| **Go** | `slog` JSON + OTel/Prometheus behind `OTLP_ENDPOINT` | container logs now; Grafana Loki later | `sentry-go` | Grafana Cloud (Phase 3) |
| **Workers** | `workers-logging` | CF dashboard, `wrangler tail`; Logpush→Loki later | `@sentry/cloudflare` | CF-native observability (already on in wrangler.toml) |
| **Mobile** | `console.*` (dev); log wrapper → breadcrumbs (prod) | Metro/Expo tools (dev); Sentry issue context (prod) | `@sentry/react-native` + Expo plugin | Sentry release health (no infra to monitor) |

Mobile has no standalone production log stream by design (volume/battery/privacy) — production "logs" are
breadcrumbs attached to Sentry error events. If ever needed, Sentry Logs is the escape hatch (quota-sensitive;
verify RN support first).

## 3. Code health layer — Sentry (all platforms)

- **Structure:** one Sentry org; **one project per deployed component** (e.g. `mobile-app`, `worker-api`,
  `go-core`), names matching component names.
- **Releases:** Sentry release = release-please tag (`<component>-vX.Y.Z`), set by deploy workflows.
  Environment tag = `staging` | `production`, matching the deploy target.
- **Secrets:** DSNs are not secrets (client-embedded by nature) — they live in env examples/config.
  `SENTRY_AUTH_TOKEN` (CI-only, for source maps + release creation) is an org-level GitHub secret.
- **Per-platform hooks:**
  - *Mobile*: SDK + Expo config plugin; source maps auto-upload on EAS Build, **scripted upload on EAS
    Update publish** (not automatic — known gotcha); release health (crash-free sessions) enabled.
  - *Workers*: SDK wraps the Hono app; unhandled exceptions + error-path capture. Verify `@sentry/cloudflare`
    maturity at implementation.
  - *Go*: init in composition root; capture in recovery middleware + `apperr` Internal-kind at the HTTP error
    writer. slog/OTel untouched.
- **Tracing:** Sentry tracing per-platform first (comes free with the SDKs). Cross-stack distributed tracing
  (app → worker → go via W3C trace headers, Sentry↔OTel bridge in Go) is a later milestone — fiddly, not
  day-one plumbing.

## 4. Operational telemetry layer — deferred, pre-wired

- **Now:** Workers use CF-native observability (logs + basic metrics, short retention). Go telemetry is
  emitted but has no aggregation backend; reading = container logs.
- **Phase 3 (when operational questions arrive — "why is p99 up?", "how much headroom?"):** Grafana Cloud
  free tier. Go: point existing `OTLP_ENDPOINT` at it + a log collector (Alloy); zero code change. Workers:
  Logpush → Loki only if cross-service log search starts hurting. Dashboards + threshold alerts live there.
- **Log field alignment (cheap, do early):** same key names for event, trace_id, component, environment in
  `workers-logging` and the Go slog handler — so queries look identical when both land in Loki.

## 5. Alerting strategy

Split rule: **code events → Sentry; behavior thresholds → Grafana/CF-native.**

Starter set (Phase 1–2, all in Sentry):
- All components: new-issue notification + frequency-spike alerts (defaults).
- Mobile: **crash-free-sessions threshold per release** — the staged-rollout halt / OTA-rollback trigger.
- Uptime: currently a gap. Interim: Sentry uptime/cron monitors on staging+production endpoints. Proper
  synthetic checks land with Grafana (Phase 3). Depends on where Go services ultimately deploy.

Notification channel (Slack/email/other): **open decision** — pick once, apply to both Sentry and Grafana.

## 6. Rollout

| Phase | What | When |
|---|---|---|
| 0 | Sentry org, project-naming convention, `SENTRY_AUTH_TOKEN` org secret | ~1 hour, before Phase 1 |
| 1 | Mobile wiring (ships inside the RN template) | with RN template build |
| 2 | Workers + Go capture hooks, deploy-workflow release steps, DSN in env examples; acceptance guardrail: all green with DSN unset | small template PRs, opportunistic |
| 3 | Grafana Cloud: OTLP endpoint, log collector, dashboards, threshold alerts, Logpush if needed | own planning doc, when operational questions arrive |
| — | gco docs: project-wide observability rule (conventions above) | after Phase 2 lands |

## 7. Rejected / deferred

| Option | Verdict | Reason |
|---|---|---|
| Firebase Crashlytics | Rejected | RN JS errors arrive as poorly-attributed native crashes; Firebase coupling |
| Bugsnag | Rejected | Key features paywalled; no advantage over Sentry |
| Self-hosted Sentry | Rejected | Very heavy ops footprint for zero functional gain at this scale |
| Datadog / New Relic | Rejected | Single tool that does cover everything — at disproportionate cost + deepest lock-in |
| OTel-native mobile instrumentation | Rejected | Immature for RN; the one place consistency would force a bad tool |
| Grafana Faro (mobile RUM) | Rejected | Web-only; no real RN support |
| GlitchTip | Noted | Sentry-protocol-compatible self-host exit valve; weak mobile symbolication — not a starting point |
| Unifying logging libraries | Rejected | Each logger is platform-right; align field conventions instead |
| Sentry-only forever | Deferred stance | Viable until operational questions arrive; Grafana added then (Phase 3), not before |
