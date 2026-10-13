// A session refused at its start, for an input its harness cannot send: its one event is the error, and nothing of
// the vendor is started.
import { Channel } from './channel.js';
import type { HarnessEvent, HarnessInput, HarnessSession } from '../contracts.js';
import { AgentError } from '../errors.js';

/**
 * The refusal of a picture part naming `detail` on a harness with no way to send it (P6, D16): `invalid`,
 * `sent: false`. Undefined when no part names one.
 */
export function detailRefusal(harness: string, input: HarnessInput): AgentError | undefined {
  if (typeof input === 'string') return undefined;
  const at = input.findIndex((part) => part.type === 'image' && part.detail !== undefined);
  if (at === -1) return undefined;
  return new AgentError(
    'invalid',
    `${harness} takes no detail on a picture: image part ${String(at)} names one`,
    { sent: false },
  );
}

/** A session whose one event is `error`, with nothing started. */
export function refusedSession(refusal: AgentError): HarnessSession {
  const events = new Channel<HarnessEvent>();
  events.push({ type: 'error', error: refusal });
  events.end();
  return {
    events,
    message: () => Promise.resolve(false),
    turn: () => undefined,
    interrupt: () => undefined,
    kill: () => undefined,
    close: () => Promise.resolve(),
  };
}
