import { claude, codex } from './backends/index.js';
import type { PromptArgs, TurnEvent } from './types.js';

/**
 * `prompt()` — dispatch by `args.provider` to the matching backend
 * (`backends/claude.ts`, `backends/codex.ts`). Every backend yields the same
 * `TurnEvent` kinds; the stream always ends in `done` (with usage) or
 * `error` (RFC §20).
 *
 * `resumeId` with `tooling.builtin === false` is a fatal caller error,
 * rejected before any process spawns (RFC §20: "`resumeId` with it is
 * rejected" — bare mode has no session file to resume). Every other
 * combination dispatches straight through.
 */
export async function* prompt(args: PromptArgs): AsyncGenerator<TurnEvent> {
  if (args.resumeId && args.tooling?.builtin === false) {
    throw new Error(
      'prompt(): resumeId is rejected together with tooling.builtin: false — bare mode has no session file to resume from (runtime RFC §20)',
    );
  }

  switch (args.provider) {
    case 'claude':
      yield* claude.run(args);
      return;
    case 'codex':
      yield* codex.run(args);
      return;
    default:
      throw new Error(`prompt(): unknown provider "${String(args.provider)}"`);
  }
}
