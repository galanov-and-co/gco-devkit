// The Pi adapter: sessions as `pi-durable` conversations on one `Harness` per run, over the endpoint the core hands
// it (RFC §3.1, D22). A start creates its conversation, or opens the stored one `spec.resumeId` names, waits for the
// opening's abort pass, acknowledges with the conversation's id (D29 S1), observes the conversation, and only then
// submits. A turn ends when its submission settles: Pi's `wait()` gives the verdict and the answer's entry, and the
// conversation's ordered observer gives the text, the message boundaries and the usage ledger in commit order. Pi's
// own retries are off, so every request is the package's (D6, D29 S5). The `Harness` opens at the run's first start
// and closes at the run's end. What differs between the builds is the `PiHost` the adapter is made on: this module
// loads no Node built-in, so the edge build can carry it.
import { BACKGROUND_CONTEXT, type Context } from '@earendil-works/chord/context';
import type { AssistantMessage, ImageContent, TextContent } from '@earendil-works/pi-ai';
import {
  createRegistry,
  MemoryStorage,
  type Conversation,
  type ConversationView,
  type EntryRecord,
  type Harness as PiHarness,
  type HarnessOptions,
  type LiveState,
  type Observation,
  type Registry,
  type SettledSubmissionRecord,
  type Storage,
  type Submission,
  type UsageState,
} from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import {
  AgentError,
  type Build,
  Channel,
  type Cost,
  type Harness,
  type HarnessContext,
  type HarnessEvent,
  type HarnessFactory,
  type HarnessInput,
  type HarnessSession,
  type SessionSpec,
  unsent,
  type Usage,
} from '@galanov-and-co/agent/harness';

import { costOf, failureOf, imageContent, readRecord, type AttemptCost } from './attempt.js';
import { classifyError } from './errors.js';
import { createPiModels, type PiModels } from './provider.js';
import { sessionExtension, sessionTools } from './tools.js';

/** Opens the run's `Harness`: `Harness.open` in the registry, a wrapper around it in a test. */
export type OpenHarness = (
  storage: Storage,
  options: HarnessOptions,
  context: Context,
) => Promise<PiHarness>;

/** What a build gives the adapter: its tools' level lists, its files and where transcripts are kept. */
export interface PiHost {
  readonly build: Build;
  /** The directory a run's sessions work in: a relative path a tool is given resolves here. */
  cwd(run: HarnessContext): string;
  /** The environment Pi's tools act on, working in `cwd`. */
  env(cwd: string): ExecutionEnv;
  /** Opens the run's stored transcripts under the agent's log directory. A host without one keeps them in memory. */
  readonly stored?: (logDir: string, runId: string) => Promise<Storage>;
}

export interface PiDeps {
  readonly open: OpenHarness;
  /**
   * The `fetch` every request goes through; the platform's when absent. A request ended before its reply sees its
   * signal end at that reply or `abortHoldMs` later (the core’s src/held-fetch.ts).
   */
  readonly fetch?: typeof fetch;
  /** Test seam: the first-byte bound of a model request in ms; `defaults.firstByteMs` when absent. */
  readonly firstByteMs?: number;
}

const context = BACKGROUND_CONTEXT;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function userInput(input: HarnessInput): string | (TextContent | ImageContent)[] {
  if (typeof input === 'string') return input;
  return input.map((part): TextContent | ImageContent => {
    if (part.type === 'text') return { type: 'text', text: part.text };
    if (part.type === 'image') return imageContent(part);
    return { type: 'text', text: `The file ${part.name} is at ${part.path}` };
  });
}

interface Ledger {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
  readonly usd: number;
}

/** A conversation's `pi.usage` ledger as one total: its `models` and `tools` buckets summed (D17). */
export function ledgerOf(usage: UsageState | undefined): Ledger {
  let input = 0;
  let cached = 0;
  let output = 0;
  let usd = 0;
  for (const bucket of usage === undefined ? [] : [usage.models, usage.tools]) {
    for (const entry of Object.values(bucket)) {
      input += entry.input + entry.cacheWrite;
      cached += entry.cacheRead;
      output += entry.output;
      usd += entry.cost.total;
    }
  }
  return { input, cached, output, usd };
}

/** A message's text: its text blocks joined. */
const textOf = (message: { readonly content: readonly unknown[] } | undefined): string =>
  (message?.content ?? [])
    .filter((part): part is TextContent => (part as { type?: unknown }).type === 'text')
    .map((part) => part.text)
    .join('');

const assistantOf = (entry: EntryRecord): AssistantMessage | undefined =>
  entry.model?.find((message): message is AssistantMessage => message.role === 'assistant');

/** The run's `Harness`, opened at its first start, with what its sessions share. */
interface Opened {
  readonly harness: PiHarness;
  readonly registry: Registry;
  readonly models: PiModels;
  /** The opening's abort pass, made by its first start (D4). */
  pass: Promise<void> | undefined;
}

/** A run's in-memory storage, released after its `Harness` closes, at the run's end (D16). */
class RunMemory extends MemoryStorage {
  override close(): Promise<void> {
    return Promise.resolve();
  }

  release(): Promise<void> {
    return super.close(context);
  }
}

/** The run's one `Harness`: opened at the first start, closed at the run's end. */
class PiRun {
  private opened: Promise<Opened> | undefined;
  private memory: RunMemory | undefined;
  private extensions = 0;

  /** Where the run's sessions work. */
  readonly cwd: string;

  constructor(
    readonly host: PiHost,
    private readonly deps: PiDeps,
    private readonly run: HarnessContext,
  ) {
    this.cwd = host.cwd(run);
  }

  /** The run's `Harness`; an opening that failed is tried again by the next start. */
  open(): Promise<Opened> {
    this.opened ??= this.openNow().catch((error: unknown) => {
      this.opened = undefined;
      throw error;
    });
    return this.opened;
  }

  private async storage(): Promise<Storage> {
    const { logDir, runId } = this.run;
    if (logDir === undefined || this.host.stored === undefined)
      return (this.memory ??= new RunMemory());
    return this.host.stored(logDir, runId);
  }

  private async openNow(): Promise<Opened> {
    const registry = createRegistry();
    const models = createPiModels(this.deps.fetch, this.deps.firstByteMs);
    const harness = await this.deps.open(
      await this.storage(),
      {
        models: models.models,
        registry,
        settings: {
          // A conversation selects its own extension; nothing is offered by default.
          extensions: [],
          // Pi retries nothing: a `transient` failure is the core's to retry (D29 S5).
          retry: { enabled: false },
          // No compaction outlives its turn: `0` turns off Pi's background band, so a threshold compaction is the
          // blocking one, which its generation owns and waits for inside the run, as it does an overflow's.
          compaction: { backgroundTokens: 0 },
          // The retention is set here, to pi-ai's own default: left out, pi-ai reads it from the host's
          // `PI_CACHE_RETENTION`, and a host variable would change the body sent to the endpoint.
          stream: { maxRetries: 0, cacheRetention: 'short' },
        },
        env: ({ cwd }) => this.host.env(cwd ?? this.cwd),
      },
      context,
    );
    return { harness, registry, models, pass: undefined };
  }

  /** A name no other session's extension on this run has. */
  extensionName(): string {
    this.extensions += 1;
    return `session-${String(this.extensions)}`;
  }

  /**
   * The opening's abort pass (D4): `abort({ background: true })` on every conversation the `Harness` names and on
   * the one being started, in one pass after the lookups, all awaited. A placed input's entry is already in the
   * transcript, so nothing placed is sent again, and a compaction killed mid-call is not paid twice. A pass that
   * failed is made again by the next start.
   */
  pass(opened: Opened, starting: Conversation): Promise<void> {
    opened.pass ??= (async () => {
      const inspection = await opened.harness.inspect(context);
      const ids = new Set([
        ...inspection.tasks.map((task) => task.record.conversationId),
        ...inspection.submissions.map((submission) => submission.conversationId),
      ]);
      ids.delete(starting.id);
      const stored = await Promise.all(
        [...ids].map((id) => opened.harness.conversation(id, context)),
      );
      const all = [starting, ...stored.filter((each) => each !== undefined)];
      await Promise.all(all.map((each) => each.abort(context, { background: true })));
    })().catch((error: unknown) => {
      opened.pass = undefined;
      throw error;
    });
    return opened.pass;
  }

  /**
   * The run's end, once every session has closed: the `Harness` closes, then the in-memory transcripts go (D16). A
   * close that rejects rejects the end, after the transcripts are released all the same.
   */
  async end(): Promise<void> {
    try {
      const opened = await this.opened?.catch(() => undefined);
      await opened?.harness.close(context);
    } finally {
      await this.memory?.release();
    }
  }
}

/** One input the conversation accepted from the session, with its settled record once Pi has one. */
interface Accepted {
  readonly submission: Submission;
  readonly settled: Promise<SettledSubmissionRecord | undefined>;
}

/** What the observer logged, in commit order, for the session to emit in that order. */
type Logged =
  | { readonly kind: 'partial'; readonly text: string }
  | { readonly kind: 'entry'; readonly entry: EntryRecord; readonly usage: UsageState | undefined }
  | { readonly kind: 'unanswered'; readonly reason: string; readonly detail?: unknown }
  /** The session could not follow Pi: its view or its wait for a verdict failed. */
  | { readonly kind: 'lost'; readonly error: AgentError };

class PiSession implements HarnessSession {
  readonly events = new Channel<HarnessEvent>();
  private conversation: Conversation | undefined;
  private observation: Observation<ConversationView> | undefined;
  /**
   * The inputs the conversation accepted from this session, and those a turn end covered: a turn ends when Pi
   * settles them with its answer.
   */
  private readonly accepted: Accepted[] = [];
  private readonly covered = new Set<Accepted>();
  /** The observer's log, and a wake for the emitter waiting on it. */
  private readonly log: Logged[] = [];
  private wake: () => void = () => undefined;
  /** The newest entry the observer has seen, and the newest partial's text it logged. */
  private seen = 0;
  private partial = '';
  /** The newest `pi.usage` the observer saw. */
  private usage: UsageState | undefined;
  /** The ledger at the last turn end: the next turn's cost is the change from it (D17). */
  private baseline: Ledger = ledgerOf(undefined);
  /**
   * The model messages the observer logged since the last turn's answer: the open turn's requests (decision 22). The
   * newest is the one an unanswered input's failure reads.
   */
  private messages: { readonly id: number; readonly message: AssistantMessage }[] = [];
  /** The current model message's text, as streamed so far. */
  private text = '';
  private submitted = false;
  private afterEnd = false;
  private over = false;
  /** The `message()` submits Pi has not answered yet: no turn end goes out while one is open (D4). */
  private readonly steering = new Set<Promise<boolean>>();
  /** Resolves when the session's events end: anything waiting on Pi waits no longer than that. */
  private readonly gone: Promise<void>;
  private leave: () => void = () => undefined;
  private submitting: Promise<void> | undefined;
  private aborting: Promise<void> | undefined;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly run: PiRun,
    private readonly spec: SessionSpec,
    input: HarnessInput,
  ) {
    this.gone = new Promise((resolve) => (this.leave = resolve));
    void this.start(input);
  }

  async message(input: HarnessInput): Promise<boolean> {
    const conversation = this.conversation;
    if (conversation === undefined || !this.submitted || this.afterEnd || !this.live())
      return false;
    // Admitted, Pi steers it into the running run, queues it behind that run, or, the run having ended, starts a
    // run for it. The turn end waits for this answer, so it knows whether its answer covers this input.
    const steer = conversation
      .submit({ type: 'input', content: userInput(input), whenBusy: 'steer' }, context)
      .then(
        (submission) => {
          this.accept(submission);
          return true;
        },
        () => false,
      );
    this.steering.add(steer);
    try {
      return await steer;
    } finally {
      this.steering.delete(steer);
    }
  }

  turn(input: HarnessInput): void {
    if (this.conversation === undefined || !this.afterEnd || !this.live()) return;
    this.afterEnd = false;
    void this.submit(this.conversation, input);
  }

  interrupt(): void {
    this.abort('stopped');
  }

  kill(): void {
    this.abort('killed');
    // A kill does not wait for the conversation to go idle (D20).
    this.fail(new AgentError('aborted', 'the Pi session was killed'));
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      await this.aborting;
      this.end();
    })();
    return this.closing;
  }

  private live(): boolean {
    return !this.over && this.aborting === undefined && this.closing === undefined;
  }

  private emit(event: HarnessEvent): void {
    if (!this.over) this.events.push(event);
  }

  /** Ends the session's events and detaches its observer. */
  private end(): void {
    if (this.over) return;
    this.over = true;
    this.observation?.detach();
    this.events.end();
    this.leave();
    this.wake();
  }

  /**
   * The session's one error, with what the ledger counted for the turn it cut off (D17, D29 S5). A turn of which
   * no request left has no cost, and its error says so, `sent: false`: every request the wrapper recorded for it
   * never left, and the ledger counted nothing. A turn with no cost for any other reason says nothing.
   */
  private fail(error: AgentError): void {
    if (this.over) return;
    const ledger = ledgerOf(this.usage);
    const usage = this.usageSince(ledger);
    const counted = usage.input + usage.cached + usage.output > 0;
    const records = this.messages.map(({ message }) => readRecord(message));
    const cost = this.cost(records, ledger);
    const nothingLeft =
      records.some((record) => record !== undefined && record.cost === undefined) &&
      !records.some((record) => costOf(record) !== undefined) &&
      !counted &&
      cost.usd === undefined;
    this.emit({
      type: 'error',
      error: nothingLeft ? unsent(error) : error,
      ...(counted ? { usage } : {}),
      ...(cost.usd === undefined ? {} : { cost }),
    });
    this.end();
  }

  private usageSince(ledger: Ledger): Usage {
    return {
      input: ledger.input - this.baseline.input,
      cached: ledger.cached - this.baseline.cached,
      output: ledger.output - this.baseline.output,
    };
  }

  /**
   * What the turn cost (decision 22): the change in the ledger, which holds each request's figure as the provider
   * wrapper settled it (provider.ts), labelled by the requests' records. `reported` when every request was and their
   * figures make up the whole change, so the figure is the provider's own to the digit; `unknown`, never 0, when a
   * request has no figure or nothing was counted; else `estimated`.
   */
  private cost(
    records: readonly (ReturnType<typeof readRecord> | undefined)[],
    ledger: Ledger,
  ): Cost {
    const usd = ledger.usd - this.baseline.usd;
    const costs = records
      .map((record) => costOf(record))
      .filter((cost): cost is AttemptCost => cost !== undefined);
    if (costs.some((cost) => cost.source === 'unknown') || !(usd > 0)) return { source: 'unknown' };
    const reported = costs.reduce(
      (sum, cost) => (cost.source === 'reported' ? sum + cost.usd : sum),
      0,
    );
    return costs.every((cost) => cost.source === 'reported') && Math.abs(reported - usd) < 1e-9
      ? { usd: reported, source: 'reported' }
      : { usd, source: 'estimated' };
  }

  /**
   * A stop or kill: before `submit()` was called nothing is submitted and the attempt ends here, before the
   * acknowledgement when none was made (D20, D29 S1); after it, the conversation is aborted with its background work,
   * and the turn fails with the ledger the observer saw by the abort's end, not before it.
   */
  private abort(how: 'stopped' | 'killed'): void {
    if (this.over || this.aborting !== undefined) return;
    if (!this.submitted) {
      this.aborting = Promise.resolve();
      this.fail(new AgentError('aborted', `${how} before the first turn`));
      return;
    }
    const conversation = this.conversation!;
    this.aborting = (async () => {
      try {
        await this.submitting;
        await conversation.abort(context, { background: true });
        this.fail(new AgentError('aborted', `the Pi turn was ${how}`));
      } catch (error) {
        this.fail(new AgentError('unknown', `Pi's abort failed: ${messageOf(error)}`));
      }
    })();
  }

  private async start(input: HarnessInput): Promise<void> {
    const { spec } = this;
    try {
      const opened = await this.run.open();
      if (this.over) return;
      const conversation =
        spec.resumeId === undefined
          ? await opened.harness.createConversation({ ownership: { kind: 'ownerless' } }, context)
          : // Pi's ids are numbers; the core holds a session's as a string.
            await opened.harness.conversation(Number(spec.resumeId) as Conversation['id'], context);
      if (conversation === undefined) {
        this.fail(new AgentError('invalid', `Pi has no stored conversation ${spec.resumeId!}`));
        return;
      }
      if (this.over) return;
      await this.run.pass(opened, conversation);
      if (this.over) return;
      const model = opened.models.register(spec.access, spec.model, spec.output);
      const extension = sessionExtension(
        this.run.extensionName(),
        sessionTools(spec, this.run.host.build),
      );
      opened.registry.install(extension);
      await conversation.configure(
        {
          model: { provider: model.provider, modelId: model.modelId },
          thinkingLevel: spec.effort ?? null,
          extensions: [extension],
          cwd: this.run.cwd,
        },
        context,
      );
      if (this.over) return;
      this.conversation = conversation;
      this.emit({ type: 'acknowledged', sessionId: String(conversation.id) });
      await this.observe(opened.harness, conversation);
      if (this.over) return;
      await this.submit(conversation, input);
    } catch (error) {
      this.fail(
        error instanceof AgentError
          ? error
          : new AgentError('unknown', `Pi could not start the session: ${messageOf(error)}`),
      );
    }
  }

  /**
   * Attaches the conversation's observer, which only records: Pi calls it inside its commits, so it must not wait. A
   * revision that comes before the attachment resolves is kept and read once the attached value says what was there
   * before.
   */
  private async observe(harness: PiHarness, conversation: Conversation): Promise<void> {
    let early: ConversationView[] | undefined = [];
    const observation = await harness.observeConversation(
      conversation.id,
      {
        advance: (call) => {
          if (call.kind !== 'value') return;
          if (early === undefined) this.record(call.value);
          else early.push(call.value);
        },
        end: (end) => {
          if (end.kind === 'listener_error' || end.kind === 'failed')
            this.push({
              kind: 'lost',
              error: new AgentError('unknown', `Pi's view failed: ${messageOf(end.error)}`),
            });
        },
      },
      context,
    );
    this.observation = observation;
    if (this.over) {
      observation.detach();
      return;
    }
    const { value } = observation;
    this.seen = Math.max(Number(value.before ?? 0), ...value.entries.map((entry) => entry.id));
    this.usage = value.docs['pi.usage'] as UsageState | undefined;
    this.baseline = ledgerOf(this.usage);
    for (const view of early) this.record(view);
    early = undefined;
    void this.emitLog();
  }

  /** Logs one revision: its new entries with the ledger that came with them, then the live partial's text. */
  private record(view: ConversationView): void {
    const usage = view.docs['pi.usage'] as UsageState | undefined;
    this.usage = usage ?? this.usage;
    for (const entry of view.entries) {
      if (entry.id <= this.seen) continue;
      this.seen = entry.id;
      this.partial = '';
      const message = assistantOf(entry);
      if (message !== undefined) this.messages.push({ id: entry.id, message });
      this.push({ kind: 'entry', entry, usage: this.usage });
    }
    const live = view.docs['pi.live'] as LiveState | undefined;
    const text = textOf(live?.generation?.message);
    if (text !== '' && text !== this.partial) {
      this.partial = text;
      this.push({ kind: 'partial', text });
    }
  }

  private push(logged: Logged): void {
    this.log.push(logged);
    this.wake();
  }

  private next(): Promise<Logged | undefined> {
    if (this.over) return Promise.resolve(undefined);
    const logged = this.log.shift();
    if (logged !== undefined) return Promise.resolve(logged);
    return new Promise<void>((resolve) => (this.wake = resolve)).then(() => this.next());
  }

  /**
   * Emits the log in its order: a turn's end holds what was logged after its answer behind it, so the next run's
   * output never comes before the turn end it follows.
   */
  private async emitLog(): Promise<void> {
    try {
      for (let logged = await this.next(); logged !== undefined; logged = await this.next()) {
        if (logged.kind === 'partial') this.say(logged.text);
        else if (logged.kind === 'entry') await this.onEntry(logged.entry, logged.usage);
        // A stop or kill fails the turn itself, once Pi's abort has settled, with what the ledger saw by then.
        else if (this.aborting !== undefined) continue;
        else if (logged.kind === 'lost') this.fail(logged.error);
        else this.fail(this.unanswered(logged));
      }
    } catch (error) {
      this.fail(
        new AgentError('unknown', `Pi's conversation could not be read: ${messageOf(error)}`),
      );
    }
  }

  /** Streams what `text`, the message so far, adds to what was streamed: nothing is emitted twice. */
  private say(text: string): void {
    const delta = text.startsWith(this.text) ? text.slice(this.text.length) : '';
    this.text = text;
    if (delta !== '') this.emit({ type: 'text', delta });
  }

  /**
   * A finished model message: the rest of its text is streamed, and the next message starts afresh. One that calls
   * tools is never an answer; any other waits for the turn's verdict, and ends the turn when it is the answer.
   */
  private async onEntry(entry: EntryRecord, usage: UsageState | undefined): Promise<void> {
    const message = assistantOf(entry);
    if (message === undefined) return;
    this.say(textOf(message));
    this.text = '';
    // Pi's own test: a `toolUse` message with no tool call is the answer.
    if (
      message.stopReason === 'toolUse' &&
      message.content.some((each) => each.type === 'toolCall')
    )
      return;
    const verdict = await this.verdict();
    if (verdict?.status === 'done' && verdict.answer === entry.id)
      await this.turnEnd(entry.id, textOf(message), usage);
  }

  /** The settled record of the oldest accepted input no turn end has covered: the turn's input. */
  private async verdict(): Promise<SettledSubmissionRecord | undefined> {
    await this.submitting;
    const oldest = this.accepted.find((each) => !this.covered.has(each));
    if (oldest === undefined) return undefined;
    return Promise.race([oldest.settled, this.gone.then(() => undefined)]);
  }

  /**
   * Why an input went unanswered, most exact first: the package's recorded failure on the newest model message,
   * then an abort, then Pi's detail or the message's error through `classifyError`. An unknown error that is not the
   * model's keeps Pi's reason.
   */
  private unanswered(logged: Extract<Logged, { kind: 'unanswered' }>): AgentError {
    const last = this.messages.at(-1)?.message;
    const recorded = failureOf(readRecord(last));
    if (recorded !== undefined) return recorded;
    if (logged.reason === 'aborted') return new AgentError('aborted', 'the Pi turn was aborted');
    const detail =
      typeof logged.detail === 'string'
        ? logged.detail
        : last?.stopReason === 'error'
          ? last.errorMessage
          : undefined;
    const unknown = `Pi left the input unanswered: ${logged.reason}`;
    if (detail === undefined || detail === '') return new AgentError('unknown', unknown);
    const error = classifyError(detail);
    return error.kind === 'unknown' && logged.reason !== 'model_error'
      ? new AgentError('unknown', `${unknown}: ${detail}`)
      : error;
  }

  private accept(submission: Submission): void {
    const settled = submission.wait(context).then(
      (record) => {
        if (record.status === 'unanswered')
          this.push({ kind: 'unanswered', reason: record.reason, detail: record.detail });
        return record;
      },
      // A wait the session's end or the `Harness`'s close cut off: nothing is settled twice.
      (error: unknown) => {
        this.push({
          kind: 'lost',
          error: new AgentError('unknown', `Pi's verdict could not be read: ${messageOf(error)}`),
        });
        return undefined;
      },
    );
    this.accepted.push({ submission, settled });
  }

  private submit(conversation: Conversation, input: HarnessInput): Promise<void> {
    this.submitted = true;
    this.submitting = conversation
      .submit({ type: 'input', content: userInput(input) }, context)
      .then(
        (submission) => this.accept(submission),
        (error: unknown) =>
          this.fail(new AgentError('unknown', `Pi refused the input: ${messageOf(error)}`)),
      );
    return this.submitting;
  }

  /**
   * Every `message()` submit has been answered, or the session is over: a stop, a kill or a close ends the wait for
   * a submit that never answers.
   */
  private async settled(): Promise<void> {
    while (this.steering.size > 0 && !this.over)
      await Promise.race([Promise.all(this.steering), this.gone]);
  }

  /**
   * The turn whose answer is `answer` ends: every accepted input Pi settled with that answer is covered, and the
   * turn continues while one is not. A `message()` admitted while the records are read is waited for and read too,
   * so an input the turn end does not count is never accepted. Its cost is the ledger logged with the answer, less
   * the last turn's.
   */
  private async turnEnd(
    answer: number,
    text: string,
    usage: UsageState | undefined,
  ): Promise<void> {
    const read = new Set<Accepted>();
    for (;;) {
      await this.settled();
      const open = this.accepted.filter((each) => !this.covered.has(each) && !read.has(each));
      if (this.over) return;
      if (open.length === 0) break;
      const records = await Promise.all(open.map((each) => each.submission.status(context)));
      for (const [index, record] of records.entries()) {
        read.add(open[index]!);
        if (record.status === 'done' && record.answer === answer) this.covered.add(open[index]!);
      }
    }
    const continues = this.accepted.some((each) => !this.covered.has(each));
    const ledger = ledgerOf(usage);
    const turn = this.messages.filter(({ id }) => id <= answer);
    this.messages = this.messages.filter(({ id }) => id > answer);
    this.afterEnd = !continues;
    this.emit({
      type: 'turnEnd',
      text,
      usage: this.usageSince(ledger),
      cost: this.cost(
        turn.map(({ message }) => readRecord(message)),
        ledger,
      ),
      continues,
    });
    this.baseline = ledger;
  }
}

/** The adapter on one build's host. */
export function createPiHarnessOn(host: PiHost, deps: PiDeps): HarnessFactory {
  return (run): Harness => {
    const shared = new PiRun(host, deps, run);
    return {
      start: (spec, input): HarnessSession => new PiSession(shared, spec, input),
      end: () => shared.end(),
    };
  };
}
