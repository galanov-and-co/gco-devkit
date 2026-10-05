// Continue waking a session with an undelivered message (RFC §13, D4, D27): run 1 stops at `maxSteps` before the
// child's report wakes the top session; the continue resumes the top session with one `start` whose input carries
// the report, which is then logged delivered.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import {
  callsOn,
  createChild,
  expectDone,
  finalOf,
  loggedOf,
  orchestrated,
  sessionIdsOf,
} from './common.js';
import { eventLogDir } from '../../../src/log.server.js';

export const continueUndeliveredCase: ContractCase = {
  name: 'continue-undelivered',
  kind: 'text',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'agent-contract-undelivered-'));
    try {
      const runId = 'contract-undelivered';
      const agent = (maxSteps: number) =>
        orchestrated(ctx, { eventLog: [eventLogDir(dir)], maxSteps });
      // The top session's turn and the child's are the two steps; the report's wake would be two more.
      const first = await ctx.collect(
        agent(2).run({
          input: `${createChild(ctx, 'Reply with the single word ok.')} Then end your turn at once, replying with the single word started.`,
          model: ctx.model,
          runId,
          tooling: 'none',
        }),
      );
      expect(finalOf(first)).toMatchObject({ type: 'error', kind: 'max_steps' });
      const [top, child] = sessionIdsOf(ctx);
      const report = loggedOf(ctx, 'message.sent').find((m) => m.from === child && m.to === top);
      expect(report, 'no report from the child to the top session').toBeDefined();
      expect(loggedOf(ctx, 'message.delivered')).toEqual([]);
      const starts = ctx.seen.starts.length;
      expectDone(
        await ctx.collect(
          agent(10).run({
            input: 'Reply with the word the child reported.',
            model: ctx.model,
            runId,
            tooling: 'none',
          }),
        ),
      );
      const woken = ctx.seen.starts.slice(starts);
      expect(woken).toHaveLength(1);
      expect(woken[0]!.spec.resumeId).toBe(top);
      expect(JSON.stringify(woken[0]!.input)).toContain(JSON.stringify(report!.text).slice(1, -1));
      expect(callsOn(ctx, starts)).not.toContain('turn');
      expect(loggedOf(ctx, 'message.delivered').map((d) => d.messageId)).toEqual([
        report!.messageId,
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
};
