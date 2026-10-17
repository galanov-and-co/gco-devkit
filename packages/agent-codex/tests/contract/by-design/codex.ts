// Codex's cases refused by design (D3): the states a live call cannot provoke on purpose. Live, each is refused by
// name; replay runs its frame, a docs frame built from the pinned protocol's generated types and the recordings.
import type { ByDesign } from '../../../../agent/tests/contract/cases/case.js';

export const byDesign: ByDesign = [
  // The vendor constrains the answer to the schema itself (live, 2026-10-05: `multipleOf: 7` answered
  // {"sum":5247755555}), so the core's check never sees a failing answer live; replay runs one.
  {
    case: 'output-invalid',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/output-invalid.json',
  },
  {
    case: 'error-limit',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/error-limit.json',
  },
  {
    case: 'error-limit-reset',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/error-limit-reset.json',
  },
  {
    case: 'error-refusal',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/error-refusal.json',
  },
  // `turn/steer` is accepted whenever a turn is in progress (live, 2026-10-05: the child's report arrived during the
  // creator's `session_read` calls and was steered in); a refusal needs the turn to end between the adapter's check
  // and the vendor's, which no prompt can time. Replay runs a refused steer.
  {
    case: 'steer-refused',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/steer-refused.json',
  },
  {
    case: 'subscription-guard',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/codex/guard-api-key.json',
  },
];
