// The Claude adapter: sessions on the Agent SDK's `query()` (RFC §3.1). One `query()` per session, called
// synchronously in `start()`; its prompt is an open stream of user messages (D4). Before the first prompt the
// subscription guard reads `accountInfo()` (D15). The first `system/init` acknowledges the start with its
// `session_id` (D29 S1); the `command_lifecycle` frames before it carry one too and are not it. A pump reads the SDK's
// messages into the session's events whether or not the core is reading, so `close()` can wait for the iterator to
// end (D20).
import type {
  Options,
  Query,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
  query as sdkQuery,
} from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';

import { removeLeftovers } from './cleanup.js';
import { ClaudeErrors } from './errors.js';
import { subscriptionRefusal } from './guard.js';
import { claudeOptions } from './options.js';
import { toolServer } from './tools.js';
import type {
  Cost,
  HarnessEvent,
  HarnessFactory,
  HarnessInput,
  HarnessSession,
  SessionSpec,
  Usage,
} from '../../contracts.js';
import { AgentError } from '../../errors.js';
import { Channel } from '../channel.js';
import { detailRefusal, refusedSession } from '../refused.js';

export interface ClaudeDeps {
  readonly query: typeof sdkQuery;
}

/** The most uuids a result lists (`user_message_uuids`, `sdk.d.ts` l.5701): more uncovered and one could be lost. */
export const MAX_UNCOVERED = 64;

type ContentBlock = Exclude<SDKUserMessage['message']['content'], string>[number];

/** A session's input as the SDK's user content: a picture given as a link goes as a URL source (P6). */
export function contentOf(input: HarnessInput): SDKUserMessage['message']['content'] {
  if (typeof input === 'string') return input;
  return input.map((part): ContentBlock => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'image') {
      if (part.data instanceof URL)
        return { type: 'image', source: { type: 'url', url: part.data.href } };
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: part.mediaType as 'image/png',
          data: Buffer.from(part.data).toString('base64'),
        },
      };
    }
    return { type: 'text', text: `The file ${part.name} is at ${part.path}` };
  });
}

interface VendorUsage {
  readonly input_tokens?: number | null;
  readonly cache_creation_input_tokens?: number | null;
  readonly cache_read_input_tokens?: number | null;
  readonly output_tokens?: number | null;
}

function usageOf({ usage }: { readonly usage: VendorUsage }): Usage {
  return {
    input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    cached: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  };
}

/** What an error event carries of the turn it cut off. */
interface Spend {
  readonly usage?: Usage;
  readonly cost?: Cost;
}

/** Whether an assistant message is the CLI's synthetic API-error message (D5); the flag is present at runtime only. */
const isApiError = (message: SDKMessage): boolean =>
  (message as { is_api_error_message?: boolean }).is_api_error_message === true;

/**
 * Whether a result ends a turn no host input started: its `origin` names a source other than a human's input
 * (`task-notification` at runtime; `SDKMessageOrigin`, `sdk.d.ts` l.5278, l.5661).
 */
const startedByVendor = (result: SDKResultMessage): boolean => {
  const kind = (result as { origin?: { kind?: unknown } }).origin?.kind;
  return kind !== undefined && kind !== 'human';
};

class ClaudeSession implements HarnessSession {
  readonly events: Channel<HarnessEvent>;
  private readonly spec: SessionSpec;
  private readonly input: HarnessInput;
  private readonly prompt = new Channel<SDKUserMessage>();
  private readonly abort = new AbortController();
  private readonly errors: ClaudeErrors;
  private readonly cwd = process.cwd();
  private options: Options | undefined;
  private query: Query | undefined;
  private pumped: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  /** Every uuid pushed, and those the results have named (D4). */
  private readonly pushed: string[] = [];
  private readonly covered = new Set<string>();
  private baseline: number;
  /**
   * What each assistant message of the turn in flight reported, by message id: a turn cut off before its result has
   * no other report. The CLI repeats a message's usage on every frame carrying one of its content blocks.
   */
  private readonly inFlight = new Map<string, Usage>();
  /** The first init's `session_id`: the acknowledgement, and the leftovers to remove (D16, D29 S1). */
  private transcriptId: string | undefined;
  /** The first prompt was pushed: the guard passed. */
  private started = false;
  /** Stopped before the first prompt: `interrupt()` during the guard. */
  private stopped = false;
  private killed = false;
  /** After the final `turnEnd`: nothing is pushed until `turn()` (D4). */
  private afterEnd = false;
  /** The events ended: an error was reported, or the SDK's iterator ended. */
  private over = false;

  constructor(spec: SessionSpec, input: HarnessInput, deps: ClaudeDeps) {
    this.spec = spec;
    this.input = input;
    this.events = new Channel<HarnessEvent>();
    this.errors = new ClaudeErrors({
      output: spec.output !== undefined,
      resumed: spec.resumeId !== undefined,
    });
    this.baseline = spec.costSoFar ?? 0;
    try {
      this.options = claudeOptions({
        spec,
        toolServer: toolServer(spec.tools),
        abortController: this.abort,
        env: process.env,
      });
      this.query = deps.query({ prompt: this.prompt, options: this.options });
    } catch (error) {
      this.fail(new AgentError('transient', `the Claude SDK did not start: ${messageOf(error)}`));
      return;
    }
    this.pumped = this.pump(this.query);
  }

  message(input: HarnessInput): Promise<boolean> {
    if (!this.started || this.over || this.killed || this.closing || this.afterEnd) {
      return Promise.resolve(false);
    }
    if (this.uncovered() >= MAX_UNCOVERED) return Promise.resolve(false);
    this.push(input);
    return Promise.resolve(true);
  }

  turn(input: HarnessInput): void {
    if (!this.started || this.over || this.killed || this.closing) return;
    this.afterEnd = false;
    this.push(input);
  }

  interrupt(): void {
    if (!this.started) {
      this.stopped = true;
      return;
    }
    void this.query?.interrupt().catch(() => undefined);
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.abort.abort();
  }

  /** Closes the query; removes nothing, since a retry or a wake may resume the session (D29). */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    if (this.killed || this.query === undefined) {
      this.closing = Promise.resolve();
      return this.closing;
    }
    this.query.close();
    this.closing = this.pumped;
    return this.closing;
  }

  private uncovered(): number {
    return this.pushed.filter((uuid) => !this.covered.has(uuid)).length;
  }

  private push(input: HarnessInput): void {
    const uuid = randomUUID();
    this.pushed.push(uuid);
    this.prompt.push({
      type: 'user',
      message: { role: 'user', content: contentOf(input) },
      parent_tool_use_id: null,
      uuid,
    });
  }

  private emit(event: HarnessEvent): void {
    if (!this.over) this.events.push(event);
  }

  /** Reports the session's one error and ends its events. */
  private fail(error: AgentError, spend: Spend = this.cutOff()): void {
    this.emit({ type: 'error', error, ...spend });
    this.end();
  }

  /** The tokens of a turn that ended with no result (D17): the sum over its assistant messages; never a cost. */
  private cutOff(): Spend {
    const usage = { input: 0, cached: 0, output: 0 };
    for (const one of this.inFlight.values()) {
      usage.input += one.input;
      usage.cached += one.cached;
      usage.output += one.output;
    }
    return usage.input + usage.cached + usage.output > 0 ? { usage } : {};
  }

  /** What an error result reports of its turn (D17): its tokens when it counted any, its cost when the total rose. */
  private resultSpend(result: SDKResultMessage): Spend {
    const usage = usageOf(result);
    return {
      ...(usage.input + usage.cached + usage.output > 0 ? { usage } : {}),
      ...(result.total_cost_usd > this.baseline ? { cost: this.cost(result) } : {}),
    };
  }

  private end(): void {
    this.over = true;
    this.events.end();
  }

  private async pump(query: Query): Promise<void> {
    try {
      if (!(await this.guard(query))) return;
      this.started = true;
      this.push(this.input);
      for await (const message of query) this.handle(message);
    } catch (error) {
      const reported = this.errors.thrown(error);
      if (reported && !this.closing) this.fail(reported);
    } finally {
      this.end();
    }
  }

  /** The subscription guard (D15); a stop or kill while it runs ends the attempt before any prompt (D20). */
  private async guard(query: Query): Promise<boolean> {
    let refusal: string | undefined;
    try {
      refusal = subscriptionRefusal(await query.accountInfo());
    } catch (error) {
      if (this.stopped || this.killed) this.fail(stoppedBeforePrompt());
      else
        this.fail(
          new AgentError('transient', `the Claude CLI did not answer: ${messageOf(error)}`),
        );
      return false;
    }
    if (this.stopped || this.killed) {
      this.fail(stoppedBeforePrompt());
      return false;
    }
    if (refusal !== undefined) {
      this.fail(new AgentError('auth', refusal));
      return false;
    }
    return true;
  }

  private handle(message: SDKMessage): void {
    if (this.over) return;
    if (message.type === 'system' && message.subtype === 'init') {
      if (this.transcriptId === undefined) {
        this.transcriptId = message.session_id;
        this.emit({ type: 'acknowledged', sessionId: message.session_id });
      }
      return;
    }
    if (message.type === 'result') {
      this.onResult(message);
      this.inFlight.clear();
      return;
    }
    if (message.type === 'assistant' && this.transcriptId === undefined) {
      this.fail(new AgentError('unknown', 'the Claude CLI answered before its init'));
      return;
    }
    if (message.type === 'assistant' && !isApiError(message))
      this.inFlight.set(message.message.id, usageOf(message.message));
    const refused = this.errors.observe(message);
    if (refused) {
      this.fail(refused);
      return;
    }
    if (message.type !== 'assistant' || isApiError(message) || message.parent_tool_use_id !== null)
      return;
    for (const block of message.message.content)
      if (block.type === 'text') this.emit({ type: 'text', delta: block.text });
  }

  private onResult(result: SDKResultMessage): void {
    const acknowledged = this.transcriptId !== undefined;
    const error = this.errors.result(result, acknowledged);
    if (error) {
      this.fail(error, this.resultSpend(result));
      return;
    }
    // A turn's end with no init before it acknowledged nothing to end.
    if (!acknowledged) {
      this.fail(new AgentError('unknown', 'the Claude CLI ended a turn before its init'));
      return;
    }
    const { continues, count } = this.coverage(result);
    if (!continues) this.afterEnd = true;
    this.emit({
      type: 'turnEnd',
      text: result.subtype === 'success' ? result.result : '',
      ...(this.spec.output !== undefined && result.subtype === 'success'
        ? { output: result.structured_output }
        : {}),
      usage: usageOf(result),
      cost: this.cost(result),
      continues,
      ...(count ? { coverage: 'count' as const } : {}),
    });
  }

  /** `continues` from the uuids the results named and the CLI's queue (D4). */
  private coverage(result: SDKResultMessage): { continues: boolean; count: boolean } {
    const queued = (result.queued_turn_count ?? 0) > 0;
    // A turn the CLI started for itself answers no push, echoed or not: an `origin` other than `human`
    // (`sdk.d.ts` l.5278ff: `channel`, `peer`, `coordinator`, `observer`, `auto-continuation`, and a `task-notification`
    // such as a `scheduled-trigger` or `session-inbox` delivery, which need no background task of ours).
    if (startedByVendor(result)) return { continues: queued || this.uncovered() > 0, count: false };
    // `user_message_uuids` is present exactly when `user_message_uuid` is (`sdk.d.ts` l.3619) and absent on a
    // delivery-failure or zeroed result, which may echo `user_message_uuid` alone (l.5643-5647).
    const named = result.user_message_uuids;
    if (named === undefined) {
      // A result naming no list closes on the count alone, which covers every push.
      if (!queued) for (const uuid of this.pushed) this.covered.add(uuid);
      return { continues: queued, count: true };
    }
    for (const uuid of named) this.covered.add(uuid);
    return { continues: queued || this.uncovered() > 0, count: false };
  }

  /**
   * This result's share of the `query()`'s running total (D17). A total below the baseline (a zeroed crash result,
   * `sdk.d.ts` l.5673) adds nothing and is no baseline: the next delta is taken from the last total that was not.
   */
  private cost(result: SDKResultMessage): Cost {
    const total = result.total_cost_usd;
    if (total < this.baseline) return { usd: 0, source: 'estimated' };
    const usd = total - this.baseline;
    this.baseline = total;
    return { usd, source: 'estimated' };
  }

  /** What the run's end removes for this session: nothing with an `eventLogDir` or before the acknowledgement. */
  removal(): Removal | undefined {
    if (this.spec.keepTranscript || this.transcriptId === undefined) return undefined;
    return { env: this.options?.env ?? {}, cwd: this.cwd, sessionId: this.transcriptId };
  }
}

const stoppedBeforePrompt = (): AgentError =>
  new AgentError('aborted', 'stopped before the first prompt');

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface Removal {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly cwd: string;
  readonly sessionId: string;
}

export function createClaudeHarness(deps: ClaudeDeps): HarnessFactory {
  return () => {
    const sessions: ClaudeSession[] = [];
    return {
      start: (spec, input): HarnessSession => {
        const refusal = detailRefusal('claude', input);
        if (refusal !== undefined) return refusedSession(refusal);
        const session = new ClaudeSession(spec, input, deps);
        sessions.push(session);
        return session;
      },
      // The run's end: every acknowledged id's transcript and folder, with no eventLogDir (D16, D29). Each removal is
      // tried; the first failure rejects, as close()'s removal did.
      end: (): Promise<void> => {
        let failure: Error | undefined;
        for (const session of sessions) {
          const removal = session.removal();
          if (removal === undefined) continue;
          try {
            removeLeftovers(removal.env, { cwd: removal.cwd, sessionId: removal.sessionId });
          } catch (error) {
            failure ??= error instanceof Error ? error : new Error(messageOf(error));
          }
        }
        return failure === undefined ? Promise.resolve() : Promise.reject(failure);
      },
    };
  };
}
