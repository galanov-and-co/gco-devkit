/**
 * The heavy-CI gate (gco-portfolio#236): a job of a heavy `gco-*` reusable runs on a workflow_dispatch, in a public
 * caller repository, or where the caller's `vars.GCO_HEAVY_CI` is 'true'. Pinned by
 * `acceptance/tests/devkit-heavy-ci-gate.unit.test.ts`.
 *
 * `visibility == 'public'`, never `private == false`: GitHub compares `null == false` as true, so an event whose
 * `repository` is null would open a `private == false` gate. A null visibility never equals 'public'.
 */
export const HEAVY_CI_GATE =
  "github.event_name == 'workflow_dispatch' || github.event.repository.visibility == 'public' || vars.GCO_HEAVY_CI == 'true'";

/** `(<gate>) && (<condition>)`, the form a gated job with a condition of its own carries. */
export const behindHeavyCiGate = (condition: string): string => `(${HEAVY_CI_GATE}) && (${condition})`;

/** An `if:` without its `${{ }}` wrapper, trimmed. */
export function bareCondition(condition: string): string {
  const text = condition.trim();
  const wrapped = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(text);
  return wrapped ? wrapped[1]! : text;
}

/**
 * The one parse of a gated `if:`. For the gate alone, `{ inner: undefined }`; for `(<gate>) && (<inner>)`, where the
 * parenthesis opened after `&&` closes only at the end, `{ inner }`; for anything else, `undefined`: the condition
 * does not open with the gate (`(<gate>) && (a) || (b)` is not gated).
 */
export function splitHeavyCiGate(condition: string): { inner: string | undefined } | undefined {
  const expr = bareCondition(condition);
  if (expr === HEAVY_CI_GATE) return { inner: undefined };
  const prefix = `(${HEAVY_CI_GATE}) && (`;
  if (!expr.startsWith(prefix) || !expr.endsWith(')')) return undefined;
  const inner = expr.slice(prefix.length, -1);
  let depth = 1;
  for (const char of inner) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0;
    if (depth === 0) return undefined;
  }
  return depth === 1 ? { inner } : undefined;
}
