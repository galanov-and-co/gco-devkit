// The limited fake's cases refused by design (D3), one of each reason, so both paths run in CI.
import type { ByDesign } from '../cases/case.js';

export const byDesign: ByDesign = [
  {
    case: 'error-limit',
    reason: 'cannot be provoked',
    frame: 'the error-limit script in tests/contract/fake.contract.test.ts',
  },
  { case: 'release', reason: 'does not arise', why: 'the limited fake has no vendor process' },
];
