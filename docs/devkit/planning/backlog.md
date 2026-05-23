- check missing testing fixtures from the tmp docs
- a11y vacuous state (if it doesn't fail on negative scenario how can we say that phase 2 is successfully done?)
- rerun full review to ensure that all key validations are covered and ensured as funcitonal
- automatically update gco packages version in scaffold as they're updated in devkit repo

2. Live test:e2e (Playwright through the real stack) can't run in CI. pnpm scaffold:dev uses
   useLocalDeps to wire scaffolded projects against the in-repo devkit — it rewrites @galanov-and-co/*
   deps to link:../../../packages/* paths. Those link: paths only resolve on the host where the
   symlinks point at real directories; inside a Docker container they're dangling references → docker
   compose build fails before the stack comes up → pnpm -F e2e test:e2e can't run. The @smoke-count
   guard (the F7 regression) is still covered (we assert that the smoke test has tagged tests; that
   runs without a live stack), but the actual e2e HTTP probes against running containers are deferred
   to a setup that uses published deps (or DinD that re-installs from registry).