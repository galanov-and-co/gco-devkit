// fal's media cases refused by design (D3). A content-policy refusal cannot be provoked on purpose: no prompt is
// known to be refused every time, and one that is refused may bill. Live, the case is refused by name; replay runs
// its docs frame, built from the 422 body fal documents for `content_policy_violation` around a live capture's
// submit and status frames (tests/contract/docs-frames.json names the page). A live run that meets a real refusal
// saves its frame under tests/contract/captured/fal/.
import type { ByDesign } from '../cases/case.js';

export const byDesign: ByDesign = [
  {
    case: 'media-refusal',
    reason: 'cannot be provoked',
    frame: 'tests/contract/recordings/fal/media-refusal.json',
  },
];
