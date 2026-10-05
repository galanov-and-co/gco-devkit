// The release of the session's vendor process (D3, D20). Live: one vendor pid at the session's `session.created`, its
// acknowledgement (D29 S1), gone within 10 s of `done`. Replay: exactly one `close()` on the session, settled before `done`.
import { expect } from 'vitest';

import type { ContractCase } from './case.js';
import { expectDone, runOn } from './common.js';

const RELEASE_MS = 10_000;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export const releaseCase: ContractCase = {
  name: 'release',
  kind: 'text',
  async run(ctx) {
    let pid: number | undefined;
    if (ctx.mode === 'live') ctx.atAcknowledged(() => void (pid = ctx.vendorPid()));
    expectDone(await runOn(ctx, { input: 'Reply with the single word ok.', tooling: 'none' }));
    if (ctx.mode === 'replay') {
      expect(ctx.seen.closes).toEqual([{ settled: true, settledBeforeFinal: true }]);
      return;
    }
    expect(pid, 'no vendor pid at the acknowledgement').toBeDefined();
    const deadline = Date.now() + RELEASE_MS;
    while (alive(pid!) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(alive(pid!), `vendor pid ${String(pid)} still answers kill -0 10 s after done`).toBe(
      false,
    );
  },
};
