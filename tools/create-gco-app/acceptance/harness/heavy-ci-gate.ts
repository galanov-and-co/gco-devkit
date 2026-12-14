/**
 * The heavy-CI gate (gco-portfolio#236): a job of a heavy `gco-*` reusable runs on a workflow_dispatch, in a public
 * caller repository, or where the caller's `vars.GCO_HEAVY_CI` is 'true'. Pinned by
 * `acceptance/tests/devkit-heavy-ci-gate.unit.test.ts`.
 */
export const HEAVY_CI_GATE =
  "github.event_name == 'workflow_dispatch' || github.event.repository.private == false || vars.GCO_HEAVY_CI == 'true'";

/** `(<gate>) && (<condition>)`, the form a gated job with a condition of its own carries. */
export const behindHeavyCiGate = (condition: string): string => `(${HEAVY_CI_GATE}) && (${condition})`;
