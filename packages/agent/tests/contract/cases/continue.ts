// Continue from a transcript (RFC §13): a second run on the first run's id resumes its top session with one
// `start` whose `spec.resumeId` is the session's id, its harness's own (D29 S1), and no `turn()`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

import { eventLogDir } from '../../../src/log.server.js';
import type { ContractCase } from './case.js';
import { callsOn, expectDone, loggedOf, sessionIdsOf } from './common.js';

export const continueCase: ContractCase = {
  name: 'continue',
  kind: 'text',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'agent-contract-continue-'));
    try {
      const agent = () => ctx.agent({ eventLog: [eventLogDir(dir)] });
      const runId = 'contract-continue';
      expectDone(
        await ctx.collect(
          agent().run({
            input: 'Remember the word KIWI. Reply with the single word ok.',
            model: ctx.model,
            runId,
            tooling: 'none',
          }),
        ),
      );
      const done = expectDone(
        await ctx.collect(
          agent().run({
            input: 'Which word did I ask you to remember? Reply with that word only.',
            model: ctx.model,
            runId,
            tooling: 'none',
          }),
        ),
      );
      expect(done.text).toMatch(/KIWI/i);
      const [top] = sessionIdsOf(ctx);
      expect(top, 'no session.created').toBeDefined();
      expect(ctx.seen.starts).toHaveLength(2);
      expect(ctx.seen.starts[1]!.spec.resumeId).toBe(top);
      expect(callsOn(ctx, 1)).not.toContain('turn');
      expect(loggedOf(ctx, 'run.started').map((e) => e.continued)).toEqual([false, true]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
