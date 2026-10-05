// What several cases share: the final event, the logged events by type, the core's calls, an agent with children,
// and the needs.
import { expect } from 'vitest';

import type { CaseContext, Need } from './case.js';
import type { AgentConfig, RunOptions } from '../../../src/agent.js';
import type { BuiltinLevel } from '../../../src/contracts.js';
import type { LogEvent, RunStreamEvent } from '../../../src/events.js';
import { builtin, sessionTools } from '../../../src/tools/presets.js';

export function finalOf(events: readonly RunStreamEvent[]): RunStreamEvent {
  const last = events.at(-1);
  expect(last, 'the run yielded no event').toBeDefined();
  return last!;
}

export function expectDone(
  events: readonly RunStreamEvent[],
): Extract<RunStreamEvent, { type: 'done' }> {
  const last = finalOf(events);
  expect(last).toMatchObject({ type: 'done' });
  return last as Extract<RunStreamEvent, { type: 'done' }>;
}

export const loggedOf = <T extends LogEvent['type']>(
  ctx: CaseContext,
  type: T,
): Extract<LogEvent, { type: T }>[] =>
  ctx.seen.logged.filter((event): event is Extract<LogEvent, { type: T }> => event.type === type);

/** A one-shot on the case's exact model. */
export const runOn = (ctx: CaseContext, options: Omit<RunOptions, 'model'>, config = {}) =>
  ctx.collect(ctx.agent(config).run({ ...options, model: ctx.model }));

export const builtinLevel = (level: BuiltinLevel): Need => ({
  capability: `offers no '${level}' built-in tools`,
  met: (declaration) => declaration.toolLevels.includes(level),
  attempt: (ctx) =>
    ctx
      .agent({ tools: [builtin(level)] })
      .run({ input: 'x', model: ctx.model, tooling: 'builtin' }),
});

export const structuredOutput: Need = {
  capability: 'does not support structured output',
  met: (declaration) => declaration.structuredOutput,
  attempt: (ctx) => ctx.agent().run({ input: 'x', model: ctx.model, output: { type: 'object' } }),
};

/** The core's calls on one session, as `call` or `call:accepted` / `call:refused` for a `message()`. */
export const callsOn = (ctx: CaseContext, session: number): string[] =>
  ctx.seen.calls
    .filter((c) => c.session === session)
    .map((c) =>
      c.accepted === undefined ? c.call : `${c.call}:${c.accepted ? 'accepted' : 'refused'}`,
    );

/** An agent with the session tools, its children on the case's one-cell category (D26). */
export const orchestrated = (ctx: CaseContext, config: Partial<AgentConfig> = {}) =>
  ctx.agent({ tools: [sessionTools], ...config });

/** The instruction to create one child on the case's category, at tooling `none`. */
export const createChild = (ctx: CaseContext, prompt: string): string =>
  `Call session_create once, with sessions set to [{"prompt": ${JSON.stringify(prompt)}, "model": "${ctx.category}", "tooling": "none"}].`;

/** The ids of the run's sessions in creation order: the top session first. */
export const sessionIdsOf = (ctx: CaseContext): string[] =>
  loggedOf(ctx, 'session.created').map((event) => event.sessionId);

/** The harness takes a `message()` during a turn (D4); without it the core wakes the session instead. */
export const midTurnInput: Need = {
  capability: 'takes no mid-turn input',
  met: (declaration) => declaration.midTurnInput,
};

/** The harness can report a mid-turn message not accepted (D3); Claude's reports every steer accepted. */
export const steerRefusal: Need = {
  capability: 'cannot report a refused steer',
  met: (declaration) => declaration.steerRefusal,
};
