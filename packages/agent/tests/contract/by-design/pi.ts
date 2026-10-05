// Pi's cases refused by design (D3). A spent key's 429 and a content-policy body cannot be provoked on purpose:
// live, each is refused by name, and replay runs its docs frame, built from fal's and OpenRouter's documented error
// bodies as the pinned pi-ai formats them. Two cases do not arise on Pi at all.
import type { ByDesign } from '../cases/case.js';

export const byDesign: ByDesign = [
  {
    case: 'error-limit',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/pi/error-limit.json',
  },
  {
    case: 'error-refusal',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/pi/error-refusal.json',
  },
  {
    case: 'error-limit-reset',
    reason: 'does not arise',
    why: 'a Pi limit carries no reset time: pi-ai reports a failed request as one string, and no response header reaches it (RFC §10)',
  },
  {
    case: 'release',
    reason: 'does not arise',
    why: 'Pi runs in-process and has no vendor process to leave behind; tests/unit/pi-close.unit.test.ts proves its Harness is released',
  },
];
