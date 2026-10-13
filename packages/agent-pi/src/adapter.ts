// The Pi adapter: sessions as `pi-durable` conversations on one `Harness` per run, over the endpoint the core hands
// it (RFC §3.1, D22). A start creates its conversation, or opens the stored one `spec.resumeId` names, waits for the
// opening's abort pass, acknowledges with the conversation's id (D29 S1), attaches the conversation's events, and
// only then submits. Our turn is one Pi run: a `turnEnd` at each `run_end` (D4). Pi's own retries are off, so every
// request is the package's (D6, D29 S5). The `Harness` closes once every session on it has closed, and a later
// start, a retry's, opens it again on the same storage (D20). What differs between the builds is the `PiHost` the
// adapter is made on: this module loads no Node built-in, so the edge build can carry it.
import type { Context } from '@earendil-works/chord';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ImageContent, Message, TextContent } from '@earendil-works/pi-ai';
import {
  createRegistry,
  MemoryStorage,
  watchEvents,
  type AgentEvent,
  type AgentEventStream,
  type Conversation,
  type Harness as PiHarness,
  type HarnessOptions,
  type Registry,
  type SnapshotEvent,
  type Storage,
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
import { createPiModels, type PiModelRef, type PiModels } from './provider.js';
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
  /** Test seam: attaches a conversation's events; `pi-durable`'s `watchEvents` when absent. */
  readonly watch?: typeof watchEvents;
}

const context = BACKGROUND_CONTEXT;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A run's in-memory storage: it outlives a closed `Harness`, so a retry's start reopens the same transcripts. */
class RunMemory extends MemoryStorage {
  override close(): Promise<void> {
    return Promise.resolve();
  }

  release(): Promise<void> {
    return super.close(context);
  }
}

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
export function ledgerOf(usage: UsageState): Ledger {
  let input = 0;
  let cached = 0;
  let output = 0;
  let usd = 0;
  for (const bucket of [usage.models, usage.tools]) {
    for (const entry of Object.values(bucket)) {
      input += entry.input + entry.cacheWrite;
      cached += entry.cacheRead;
      output += entry.output;
      usd += entry.cost.total;
    }
  }
  return { input, cached, output, usd };
}

/** One opening of the run's `Harness`, with what its sessions share. */
interface Opened {
  readonly harness: PiHarness;
  readonly registry: Registry;
  readonly models: PiModels;
  /** The opening's abort pass, made by its first start (D4). */
  pass: Promise<void> | undefined;
}

/** The run's `Harness`: opened at a start, closed once every session on it has closed, opened again by a later start. */
class PiRun {
  private opened: Promise<Opened> | undefined;
  private closing: Promise<void> = Promise.resolve();
  private started = 0;
  private closed = 0;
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

  get watch(): typeof watchEvents {
    return this.deps.watch ?? watchEvents;
  }

  /** Counts a session in, so the `Harness` stays open until its `close()`. */
  enter(): void {
    this.started += 1;
  }

  open(): Promise<Opened> {
    this.opened ??= this.closing.then(() => this.openNow());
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
   * transcript, so nothing placed is sent again, and a compaction killed mid-call is not paid twice.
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
    })();
    return opened.pass;
  }

  /**
   * A session's `close()` counts here; the last one closes the `Harness` (D20). A `Harness.close()` that rejects
   * rejects that session's `close()` and nothing after it: a later start opens a new `Harness` on the same storage,
   * and the run's end still releases its transcripts.
   */
  leave(): Promise<void> {
    this.closed += 1;
    if (this.closed < this.started || this.opened === undefined) return this.closing;
    const opened = this.opened;
    this.opened = undefined;
    const closed = opened.then(
      ({ harness }) => harness.close(context),
      // The opening failed: there is no `Harness` to close.
      () => undefined,
    );
    this.closing = closed.catch(() => undefined);
    return closed;
  }

  /** The run's end: the in-memory transcripts go with it (D16). */
  async end(): Promise<void> {
    await this.closing;
    await this.memory?.release();
  }
}

class PiSession implements HarnessSession {
  readonly events = new Channel<HarnessEvent>();
  private conversation: Conversation | undefined;
  private stream: AgentEventStream | undefined;
  private model: PiModelRef | undefined;
  /** The submission ids the conversation accepted from this session, and those a run end or snapshot covered (D4). */
  private readonly accepted: string[] = [];
  private readonly covered = new Set<string>();
  /** The ledger at the last turn end: the next turn's cost is the change from it (D17). */
  private baseline: Ledger = { input: 0, cached: 0, output: 0, usd: 0 };
  private ledger: Ledger = this.baseline;
  /** The current model message's text: a turn's text is its last message's. */
  private text = '';
  /** The in-flight message's text blocks, by their index in its content. */
  private readonly blocks = new Map<number, string>();
  /**
   * How the run's last model message ended, when in an error or an abort. Pi appends such a message and goes on
   * with the same run after an overflow it compacts for, a retry, or a partial left by an interrupted request: a
   * later message of the run replaces it, so only what the run ended with fails the turn.
   */
  private stopped: AgentError | undefined;
  /** The failure the package recorded on the run's last model message, which outranks Pi's string for it. */
  private recorded: AgentError | undefined;
  /** What each model request of the open turn cost, by the package's record on its message (decision 22). */
  private costs: AttemptCost[] = [];
  /** How many model requests of the open turn the package recorded as never having left. */
  private unsent = 0;
  /** Why Pi settled this session's input unanswered: `'undetailed'` when its record says no more than that. */
  private unanswered: AgentError | 'undetailed' | undefined;
  private submitted = false;
  private afterEnd = false;
  private over = false;
  /** The `message()` submits Pi has not answered yet: no turn end goes out while one is open (D4). */
  private readonly steering = new Set<Promise<boolean>>();
  /** Resolves when the session's events end: a turn end held for an answer waits no longer than that. */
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
    run.enter();
    void this.start(input);
  }

  async message(input: HarnessInput): Promise<boolean> {
    const conversation = this.conversation;
    if (conversation === undefined || !this.submitted || this.afterEnd || !this.live())
      return false;
    // Admitted, Pi steers it into the running run, queues it behind that run, or, the run's end having been
    // committed first, places it on the idle conversation and starts a run for it in the same commit (D4). In each
    // case a `run_end` names its id, and the turn end that waited for this answer counts it.
    const steer = conversation
      .submit({ type: 'input', content: userInput(input), whenBusy: 'steer' }, context)
      .then(
        (submission) => {
          this.accepted.push(String(submission.id));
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

  /**
   * Every `message()` submit has been answered, or the session is over: a stop, a kill or a close ends the wait for
   * a submit that never answers.
   */
  private async settled(): Promise<void> {
    while (this.steering.size > 0 && !this.over)
      await Promise.race([Promise.all(this.steering), this.gone]);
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
      const failure = await this.release().then(
        () => undefined,
        (error: unknown) => error,
      );
      this.end();
      await this.run.leave();
      if (failure !== undefined)
        throw failure instanceof Error ? failure : new Error(messageOf(failure));
    })();
    return this.closing;
  }

  /** Stops the stream this session attached, once, after any abort it made has settled. */
  private async release(): Promise<void> {
    await this.aborting;
    await this.stream?.stop();
  }

  private live(): boolean {
    return !this.over && this.aborting === undefined && this.closing === undefined;
  }

  private emit(event: HarnessEvent): void {
    if (!this.over) this.events.push(event);
  }

  private end(): void {
    if (this.over) return;
    this.over = true;
    this.events.end();
    this.leave();
  }

  /**
   * The session's one error, with what the ledger counted for the turn it cut off (D17, D29 S5). A turn of which
   * no request left has no cost, and its error says so, `sent: false`: every request the wrapper recorded for it
   * never left, and the ledger counted nothing. A turn with no cost for any other reason says nothing.
   */
  private fail(error: AgentError): void {
    const usage = this.usage();
    const counted = usage.input + usage.cached + usage.output > 0;
    const cost = this.cost();
    const nothingLeft =
      this.unsent > 0 && this.costs.length === 0 && !counted && cost.usd === undefined;
    this.emit({
      type: 'error',
      error: nothingLeft ? unsent(error) : error,
      ...(counted ? { usage } : {}),
      ...(cost.usd === undefined ? {} : { cost }),
    });
    this.end();
  }

  private usage(): Usage {
    return {
      input: this.ledger.input - this.baseline.input,
      cached: this.ledger.cached - this.baseline.cached,
      output: this.ledger.output - this.baseline.output,
    };
  }

  /**
   * What the turn cost so far (decision 22): the change in the ledger, which holds each request's figure as the
   * provider wrapper settled it (provider.ts), labelled by the requests' records. `reported` when every request
   * was and their figures make up the whole change, so the figure is the provider's own to the digit; `unknown`,
   * never 0, when a request has no figure or nothing was counted; else `estimated`.
   */
  private cost(): Cost {
    const usd = this.ledger.usd - this.baseline.usd;
    if (this.costs.some((cost) => cost.source === 'unknown') || !(usd > 0))
      return { source: 'unknown' };
    const reported = this.costs.reduce(
      (sum, cost) => (cost.source === 'reported' ? sum + cost.usd : sum),
      0,
    );
    return this.costs.every((cost) => cost.source === 'reported') && Math.abs(reported - usd) < 1e-9
      ? { usd: reported, source: 'reported' }
      : { usd, source: 'estimated' };
  }

  /**
   * A stop or kill: before `submit()` was called nothing is submitted and the attempt ends here, before the
   * acknowledgement when none was made (D20, D29 S1); after it, the conversation is aborted with its background work.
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
        // The run's last batch carries its ledger; it is delivered after the commit `abort()` waited for.
        await new Promise((resolve) => setImmediate(resolve));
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
      this.model = opened.models.register(spec.access, spec.model, spec.output);
      const extension = sessionExtension(
        this.run.extensionName(),
        sessionTools(spec, this.run.host.build),
      );
      opened.registry.install(extension);
      await conversation.configure(
        {
          model: { provider: this.model.provider, modelId: this.model.modelId },
          thinkingLevel: spec.effort ?? null,
          extensions: [extension],
          cwd: this.run.cwd,
        },
        context,
      );
      if (this.over) return;
      this.conversation = conversation;
      this.emit({ type: 'acknowledged', sessionId: String(conversation.id) });
      const stream = await this.run.watch(opened.harness, conversation.id, context);
      if (this.over) {
        // The session ended while the events were being attached: its close() found no stream to stop.
        await stream.stop();
        return;
      }
      this.stream = stream;
      this.baseline = this.ledger = ledgerOf(stream.snapshot.usage);
      // Pi delivers a watch's batches one at a time, each after the listener's promise: a held batch holds the rest.
      stream.start((events) => this.onBatch(events));
      await this.submit(conversation, input);
    } catch (error) {
      this.fail(
        error instanceof AgentError
          ? error
          : new AgentError('unknown', `Pi could not start the session: ${messageOf(error)}`),
      );
    }
  }

  private submit(conversation: Conversation, input: HarnessInput): Promise<void> {
    this.submitted = true;
    this.submitting = conversation
      .submit({ type: 'input', content: userInput(input) }, context)
      .then(
        (submission) => void this.accepted.push(String(submission.id)),
        (error: unknown) =>
          this.fail(new AgentError('unknown', `Pi refused the input: ${messageOf(error)}`)),
      );
    return this.submitting;
  }

  /**
   * One commit's events. A turn closes on the whole batch: its ledger and its submission follow its `run_end`. A
   * batch that can end a turn waits for the `message()` submits in flight, so `continues` counts each one's id.
   */
  private async onBatch(events: readonly AgentEvent[]): Promise<void> {
    if (events.some((event) => event.type === 'run_end' || event.type === 'snapshot'))
      await this.settled();
    if (this.over) return;
    let ended: readonly unknown[] | undefined;
    try {
      for (const event of events) {
        if (event.type === 'snapshot') this.onSnapshot(event);
        else if (event.type === 'usage_changed') this.ledger = ledgerOf(event.usage);
        else if (event.type === 'message_start' && event.message.role === 'assistant') {
          this.text = '';
          // A message's first commit can already hold text.
          this.onUpdate([{ type: 'message', message: event.message }]);
        } else if (event.type === 'message_update') this.onUpdate(event.changes);
        else if (event.type === 'message_end') this.onMessage(event.entry.model?.[0]);
        else if (event.type === 'submission') this.onSubmission(event.record);
        else if (event.type === 'run_end') ended = event.inputs;
      }
    } catch (error) {
      this.fail(new AgentError('unknown', `Pi's events could not be read: ${messageOf(error)}`));
      return;
    }
    if (ended !== undefined) this.onRunEnd(ended.map(String));
  }

  /**
   * The in-flight message's changes. Its text reaches us as deltas, as a block that starts with text, or as a whole
   * block or message replaced (a partial's first commit): each block's text is kept, and what is new is streamed.
   */
  private onUpdate(changes: Extract<AgentEvent, { type: 'message_update' }>['changes']): void {
    for (const change of changes) {
      if (change.type === 'message') {
        this.blocks.clear();
        for (const [index, block] of change.message.content.entries())
          if (block.type === 'text') this.blocks.set(index, block.text);
      } else if (change.type === 'text_delta') {
        this.blocks.set(
          change.contentIndex,
          (this.blocks.get(change.contentIndex) ?? '') + change.delta,
        );
      } else if (
        (change.type === 'text_start' || change.type === 'block') &&
        change.block.type === 'text'
      ) {
        this.blocks.set(change.contentIndex, change.block.text);
      }
    }
    this.say(
      [...this.blocks.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, text]) => text)
        .join(''),
    );
  }

  /** Streams what `text`, the message so far, adds to what was streamed: nothing is emitted twice. */
  private say(text: string): void {
    const delta = text.startsWith(this.text) ? text.slice(this.text.length) : '';
    this.text = text;
    if (delta !== '') this.emit({ type: 'text', delta });
  }

  /** A finished model message: its text is the turn's, should it be the run's last. */
  private onMessage(message: Message | undefined): void {
    if (message?.role !== 'assistant') return;
    const text = message.content
      .filter((part): part is TextContent => part.type === 'text')
      .map((part) => part.text)
      .join('');
    // Text that reached the message whole, with no change of its own, is streamed here.
    this.say(text);
    // A failure the package recorded on the message (attempt.ts) keeps its kind; Pi's own is a string to classify.
    const record = readRecord(message);
    this.recorded = failureOf(record);
    const cost = costOf(record);
    if (cost !== undefined) this.costs.push(cost);
    // The wrapper's record with no cost is a request that never left (provider.ts).
    else if (record !== undefined && record.cost === undefined) this.unsent += 1;
    if (message.stopReason === 'error')
      this.stopped = this.recorded ?? classifyError(message.errorMessage ?? '');
    else if (message.stopReason === 'aborted')
      this.stopped = new AgentError('aborted', 'the Pi turn was aborted');
    else this.stopped = undefined;
  }

  private onSubmission(record: Extract<AgentEvent, { type: 'submission' }>['record']): void {
    if (record.status !== 'unanswered' || !this.accepted.includes(String(record.id))) return;
    if (record.reason === 'aborted')
      this.unanswered = new AgentError('aborted', 'the Pi turn was aborted');
    else if (typeof record.detail === 'string') this.unanswered = classifyError(record.detail);
    else this.unanswered ??= 'undetailed';
  }

  private continues(): boolean {
    return this.accepted.some((id) => !this.covered.has(id));
  }

  private onRunEnd(inputs: readonly string[]): void {
    // The submission's record is the run's own verdict; the last message's stands where the batch held none.
    const failure =
      this.recorded ??
      (this.unanswered === 'undetailed'
        ? (this.stopped ?? classifyError(''))
        : (this.unanswered ?? this.stopped));
    if (failure !== undefined) {
      this.fail(failure);
      return;
    }
    for (const id of inputs) this.covered.add(id);
    this.turnEnd(this.text);
  }

  /**
   * A watch overflow replaced lost batches with the newest state (D4): every accepted id in neither its run nor its
   * inbox was answered meanwhile, so the turn closes on the count, with no text, at the snapshot's ledger.
   */
  private onSnapshot(snapshot: SnapshotEvent): void {
    this.ledger = ledgerOf(snapshot.usage);
    const open = new Set([
      ...(snapshot.run?.inputs ?? []).map(String),
      ...snapshot.inbox.map((item) => String(item.id)),
    ]);
    const closed = this.accepted.filter((id) => !this.covered.has(id) && !open.has(id));
    if (closed.length === 0) return;
    for (const id of closed) this.covered.add(id);
    this.turnEnd('', 'count');
  }

  private turnEnd(text: string, coverage?: 'count'): void {
    const continues = this.continues();
    this.afterEnd = !continues;
    this.emit({
      type: 'turnEnd',
      text,
      usage: this.usage(),
      cost: this.cost(),
      continues,
      ...(coverage === undefined ? {} : { coverage }),
    });
    this.baseline = this.ledger;
    this.costs = [];
    this.unsent = 0;
    this.text = '';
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
