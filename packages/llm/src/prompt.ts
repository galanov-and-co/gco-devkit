import type { PromptArgs, TurnEvent } from './types.js';

/**
 * `prompt()` — stubbed in Phase 1. Neither backend (`backends/claude.ts`,
 * `backends/codex.ts`) exists yet; Phase 2 replaces this with the real
 * dispatch (RFC §20: input in, a stream of `TurnEvent`s out, ending in
 * `done` + usage). Calling it before then is a caller error, not a
 * silent no-op, so it refuses at once rather than returning an empty stream.
 */
export function prompt(_args: PromptArgs): AsyncGenerator<TurnEvent> {
  void _args; // Phase 2 dispatches on it; the stub only needs the signature to match.
  throw new Error(
    'no backend: @galanov-and-co/llm has no vendor backend yet (Phase 1 ships only the vendor-neutral surface; Phase 2 adds prompt())',
  );
}
