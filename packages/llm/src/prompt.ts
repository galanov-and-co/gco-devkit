import { claude, codex } from './backends/index.js';
import { classifyError } from './errors.js';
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
 *
 * Because this is a generator function, none of its body — including that
 * rejection — runs until the caller pulls the first item (`.next()` or the
 * first iteration of a `for await`); calling `prompt(args)` itself only
 * constructs the generator object and returns immediately, spawning
 * nothing yet.
 */
export async function* prompt(args: PromptArgs): AsyncGenerator<TurnEvent> {
  if (args.resumeId && args.tooling?.builtin === false) {
    throw new Error(
      'prompt(): resumeId is rejected together with tooling.builtin: false — bare mode has no session file to resume from (runtime RFC §20)',
    );
  }

  const backend =
    args.provider === 'claude' ? claude : args.provider === 'codex' ? codex : undefined;
  if (backend === undefined) {
    throw new Error(`prompt(): unknown provider "${String(args.provider)}"`);
  }

  // A harness can fail before it emits a terminal event (for example, an
  // executable missing from PATH). Keep the public stream's error contract
  // for both current providers and any backend added to this dispatch.
  try {
    yield* backend.run(args);
  } catch (error) {
    yield { kind: 'error', classified: classifyError(error) };
  }
}
