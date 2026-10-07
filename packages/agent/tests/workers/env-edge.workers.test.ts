// Pi's edge environment inside `workerd`, on the Worker's own temporary files under `/tmp`: the cases Node also
// runs (tests/unit/pi-env-edge.unit.test.ts).
import { mkdirSync } from 'node:fs';
import { describe } from 'vitest';

import { envEdgeCases } from './env-edge.cases.js';

const ROOT = '/tmp/agent-env-edge-test';

describe('Pi’s edge environment, in workerd', () => {
  envEdgeCases(
    () => {
      mkdirSync(ROOT, { recursive: true });
      return ROOT;
    },
    { runtime: 'workerd' },
  );
});
