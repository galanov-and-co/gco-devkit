// What a live run's Codex sessions leave on the machine: the rollouts they kept, registered from each `thread/start`
// and `thread/resume` answer and removed when the live file ends, by the core's teardown
// (../../../agent/tests/live/residue.ts).
import { rmSync } from 'node:fs';

import { keepResidue } from '../../../agent/tests/live/residue.js';
import { checkedRollout } from '../../src/adapter.js';

export interface KeptRollout {
  /** The rollout path the app-server's answer named. */
  readonly file: string;
  /** The process's `CODEX_HOME`. */
  readonly home: string;
  readonly threadId: string;
}

/**
 * Registers a Codex session's rollout for removal by its exact path, checked to be its thread's file under
 * `<CODEX_HOME>/sessions/`; a resumed thread registers it again.
 */
export function keepRollout({ file, home, threadId }: KeptRollout): void {
  keepResidue('rollouts', file, () =>
    rmSync(checkedRollout(file, home, threadId), { force: true }),
  );
}
