// Continuing a run (RFC §13, D4): the refusals, and which sessions the continued run wakes with what. No Node
// built-in: the log is read and repaired through the server sink (D29).
import type { ToolingLevel } from './contracts.js';
import type { RunState } from './log.js';

/** The note a holder of an `in_progress` task continues with (RFC §13 item 2). */
export const RESTART_NOTE = 'The run restarted. Check your task and continue.';

/** A call of ours the process died in, as its session reads it at its next start (RFC §13). */
export const unknownOutcome = (tool: string, callId: string): string =>
  `Your call of ${tool} (${callId}) was running when the run stopped; its outcome is unknown.`;

/** Why this agent cannot continue the run its log recorded, or undefined (RFC §13). */
export function continueRefusal(
  runId: string,
  state: RunState,
  agent: {
    readonly harnesses: readonly string[];
    readonly tools: readonly string[];
    readonly tooling: ToolingLevel;
  },
): string | undefined {
  const recorded = state.recorded;
  // A log with no top session is a run whose top session was never acknowledged: it starts afresh (D29 S1).
  if (recorded === undefined) return `run ${runId} has a log with no run.started to continue`;
  if (recorded.kind === 'media') return `run ${runId} is a media run; continue it with image()`;
  const harness = recorded.harnesses.find((id) => !agent.harnesses.includes(id));
  if (harness !== undefined)
    return `run ${runId} cannot continue: it ran on harness ${harness}, which this agent lacks`;
  const tool = recorded.tools.find((name) => !agent.tools.includes(name));
  if (tool !== undefined)
    return `run ${runId} cannot continue: it ran with tool ${tool}, which this agent lacks`;
  if (agent.tooling !== recorded.tooling)
    return `run ${runId} cannot continue at tooling '${agent.tooling}': it ran at '${recorded.tooling}'`;
  return undefined;
}

/** One session the continue wakes: with `input` (the top session), its undelivered messages, the note. */
export interface WakeItem {
  readonly sessionId: string;
  readonly input: boolean;
  readonly messages: string[];
  note: boolean;
}

/**
 * The sessions to wake, in order: the top session with `input`, when it was acknowledged; each holder of an
 * `in_progress` task with the note; each session with undelivered messages, with them. A session under several items
 * is woken once (D4).
 */
export function wakePlan(state: RunState): WakeItem[] {
  const items = new Map<string, WakeItem>();
  const item = (sessionId: string): WakeItem => {
    let found = items.get(sessionId);
    if (found === undefined) {
      found = { sessionId, input: sessionId === state.top, messages: [], note: false };
      items.set(sessionId, found);
    }
    return found;
  };
  if (state.top !== undefined) item(state.top);
  for (const task of state.tasks.values()) {
    if (task.status === 'in_progress' && task.holder !== undefined) item(task.holder).note = true;
  }
  for (const [messageId, message] of state.messages) {
    if (!message.delivered) item(message.to).messages.push(messageId);
  }
  return [...items.values()];
}

/** Why this agent cannot continue the media run its log recorded, or undefined (RFC §17). */
export function mediaContinueRefusal(
  runId: string,
  state: RunState,
  harnesses: readonly string[],
): string | undefined {
  const recorded = state.recorded;
  if (recorded === undefined) return `run ${runId} has a log with no run.started to continue`;
  if (recorded.kind !== 'media') return `run ${runId} is an agent run; continue it with run()`;
  const harness = recorded.harnesses.find((id) => !harnesses.includes(id));
  if (harness !== undefined)
    return `run ${runId} cannot continue: it ran on harness ${harness}, which this agent lacks`;
  return undefined;
}
