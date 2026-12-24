// Claude's cases refused by design: the states a live call cannot provoke on purpose. Live, each is refused by
// name; replay runs its frame. A spent subscription and a refusal replay a docs frame from the pinned SDK's types;
// the subscription guard replays the account frames tests/live/claude-account.probe.ts recorded.
import type { ByDesign } from '../../../../agent/tests/contract/cases/case.js';

export const byDesign: ByDesign = [
  // The CLI checks `outputFormat`'s schema itself and retries until the answer passes (live, 2026-10-03: {sum: 5}
  // refused, {sum: 7} returned), so the core's check never sees a failing answer live; replay runs one.
  {
    case: 'output-invalid',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/claude/output-invalid.json',
  },
  {
    case: 'error-limit',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/claude/error-limit.json',
  },
  {
    case: 'error-limit-reset',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/claude/error-limit-reset.json',
  },
  {
    case: 'error-refusal',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/claude/error-refusal.json',
  },
  {
    case: 'subscription-guard',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/claude/guard-*.json',
  },
];
