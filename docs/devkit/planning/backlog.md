- check that we're running lint --fix in CI pipelines - we shouldn't be mutating code and should fail on lint issues
  when running CI
- check missing testing fixtures from the tmp docs
- a11y vacuous state (if it doesn't fail on negative scenario how can we say that phase 2 is successfully done?)
- rerun full review to ensure that all key validations are covered and ensured as funcitonal
- automatically update gco packages version in scaffold as they're updated in devkit repo

- review CI workflows introduced for devkit and how CI looks like
- explore introducing consolidated doctor check for devkit similar to how we did it for gco apps
- explore whether renovate can run on internal packages to avoid separate sync scripts

pnpm -C tools/create-gco-app test:acceptance \
--reporter=verbose --reporter=json --outputFile=/tmp/t3.json \
2>&1 | tee /tmp/t3-full.log