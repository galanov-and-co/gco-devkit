// Messages between a run's sessions (RFC §11, D4): the queue of each target's undelivered messages and the text a
// harness receives. The log holds each message's body; the mailbox holds only what is waiting and where.
import type { HarnessInput, HarnessInputPart } from './contracts.js';

interface Waiting {
  readonly id: string;
  /** The harness did not accept it mid-turn: only a `turn()` or a `start` carries it now (D4). */
  refused: boolean;
}

/** Each session's undelivered messages, in the order they were sent, and those handed to `message()` unanswered. */
export class Mailbox {
  private readonly waiting = new Map<string, Waiting[]>();
  private readonly inFlight = new Map<string, string>();

  /** A message to `to` that waits for a delivery (D4). */
  hold(to: string, id: string): void {
    this.list(to).push({ id, refused: false });
  }

  /** Handed to the target's `message()`: waiting for its answer. */
  sending(to: string, id: string): void {
    this.inFlight.set(id, to);
  }

  /** The target answered. A message it did not accept waits for its next turn, behind none it was sent after. */
  answered(id: string, accepted: boolean): void {
    const to = this.inFlight.get(id);
    this.inFlight.delete(id);
    if (to === undefined || accepted) return;
    const list = this.list(to);
    list.push({ id, refused: true });
  }

  /** The messages a mid-turn `message()` may carry now, taken from the queue. */
  takeMidTurn(to: string): string[] {
    const list = this.list(to);
    const taken = list.filter((entry) => !entry.refused);
    this.waiting.set(
      to,
      list.filter((entry) => entry.refused),
    );
    return taken.map((entry) => entry.id);
  }

  /** Every waiting message, for the input of a `turn()` or a `start`, taken from the queue. */
  takeAll(to: string): string[] {
    const taken = this.list(to).map((entry) => entry.id);
    this.waiting.delete(to);
    return taken;
  }

  /** Puts messages back at the head of the queue: their carrier was not made or ended unacknowledged (D4, D27). */
  restore(to: string, ids: readonly string[]): void {
    this.waiting.set(to, [...ids.map((id) => ({ id, refused: true })), ...this.list(to)]);
  }

  waitingFor(to: string): number {
    return this.waiting.get(to)?.length ?? 0;
  }

  /** Whether a message to a session `live` accepts is waiting or unanswered: the quiet rule's second half (D4). */
  undelivered(live: (sessionId: string) => boolean): boolean {
    for (const to of this.inFlight.values()) if (live(to)) return true;
    for (const [to, list] of this.waiting) if (list.length > 0 && live(to)) return true;
    return false;
  }

  private list(to: string): Waiting[] {
    let list = this.waiting.get(to);
    if (list === undefined) {
      list = [];
      this.waiting.set(to, list);
    }
    return list;
  }
}

/** A message as its target reads it. */
export const messageText = (from: string, text: string): string =>
  `Message from session ${from}:\n${text}`;

/** One input from several: one item passes through; more become text parts, files and images kept (D4). */
export function composeInput(items: readonly HarnessInput[]): HarnessInput {
  if (items.length === 1) return items[0]!;
  const parts: HarnessInputPart[] = [];
  for (const item of items) {
    if (typeof item === 'string') parts.push({ type: 'text', text: item });
    else parts.push(...item);
  }
  return parts;
}
