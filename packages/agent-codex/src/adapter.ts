// The Codex adapter: sessions on `codex app-server`, one process per session (RFC §3.1, D20). A session runs
// `initialize`, the subscription guard (`account/read`, D15), the model check (`model/list`, D15), `config/read` for
// the inherited MCP servers (D11), then `thread/start`, or `thread/resume` on `spec.resumeId`; that answer's
// `thread.id` is the acknowledgement (D29 S1), and `turn/start` follows. A stop or kill before `turn/start` has gone
// out sends nothing further and ends the attempt before the acknowledgement (D20). Turn failures arrive at
// `turn/completed` (D15); an app-server exit is `transient`, whoever stopped it (D6).
import {
  AgentError,
  Channel,
  detailRefusal,
  type HarnessEvent,
  type HarnessFactory,
  type HarnessInput,
  type HarnessSession,
  refusedSession,
  type SessionSpec,
} from '@galanov-and-co/agent/harness';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative, isAbsolute } from 'node:path';

import {
  enabledServers,
  inheritedServers,
  resumeParams,
  startParams,
  turnParams,
} from './config.js';
import { isUsageLimit, latestReset, turnError } from './errors.js';
import type { GetAccountRateLimitsResponse } from './protocol/v2/GetAccountRateLimitsResponse.js';
import type { Model } from './protocol/v2/Model.js';
import type { ThreadItem } from './protocol/v2/ThreadItem.js';
import type { ThreadTokenUsageUpdatedNotification } from './protocol/v2/ThreadTokenUsageUpdatedNotification.js';
import type { Turn } from './protocol/v2/Turn.js';
import type { UserInput } from './protocol/v2/UserInput.js';
import { RpcFailure, type CodexTransport, type Exit, type TransportFactory } from './transport.js';
import { VERSION } from './version.js';

export interface CodexDeps {
  /** Makes one app-server connection per session (D20). */
  readonly transport: TransportFactory;
}

/** How long an interrupt waits for the turn to end, and `close()` for the process to exit, before `SIGKILL` (D20). */
export const STOP_TIMEOUT_MS = 5000;

/** The error -32003 answer: a credential or attestation this client does not hold. */
const NOT_OURS = -32003;
const PACKAGE = '@galanov-and-co/agent';
const REJECTION = `${PACKAGE} answers approvals itself and grants none`;

/** The item types that answer a steer: the turn's output (D4, D5). */
const OUTPUT_ITEMS: ReadonlySet<string> = new Set([
  'agentMessage',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'webSearch',
  'imageView',
  'imageGeneration',
  'plan',
]);

function userInput(input: HarnessInput): UserInput[] {
  if (typeof input === 'string') return [{ type: 'text', text: input, text_elements: [] }];
  return input.map((part): UserInput => {
    if (part.type === 'text') return { type: 'text', text: part.text, text_elements: [] };
    if (part.type === 'image')
      return {
        type: 'image',
        // A picture given as a link passes as it is (P6).
        url:
          part.data instanceof URL
            ? part.data.href
            : `data:${part.mediaType};base64,${Buffer.from(part.data).toString('base64')}`,
      };
    return {
      type: 'text',
      text: `The file ${part.name} is at ${part.path}`,
      text_elements: [],
    };
  });
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** JSON-RPC's internal error: the vendor failed the request, not refused it. */
const RPC_INTERNAL_ERROR = -32603;

/**
 * A request's failure (D6): an error answer is the vendor refusing it, except an internal error, which is passing, as
 * is anything the process lost.
 */
const requestError = (error: unknown, what: string): AgentError =>
  error instanceof RpcFailure && error.code !== RPC_INTERNAL_ERROR
    ? new AgentError('invalid', `Codex refused ${what}: ${error.message}`)
    : new AgentError('transient', `${what} failed: ${messageOf(error)}`);

interface Steer {
  readonly id: string;
  readonly input: HarnessInput;
}

/** One turn as the adapter tracks it. */
interface TurnState {
  id: string | undefined;
  text: string;
  /** The turn's items in the order first seen: type, and a `userMessage`'s `clientId`. */
  readonly items: { id: string; type: string; clientId: string | null }[];
  /** `turn/completed` arrived: anything later for this turn is ignored. */
  done: boolean;
  /** Its `turnEnd` carried the usage: an error after it reports none again. */
  reported: boolean;
}

const newTurn = (): TurnState => ({
  id: undefined,
  text: '',
  items: [],
  done: false,
  reported: false,
});

class CodexSession implements HarnessSession {
  readonly events = new Channel<HarnessEvent>();
  private readonly spec: SessionSpec;
  private readonly cwd = process.cwd();
  private transport: CodexTransport | undefined;
  /** The servers whose MCP tool calls are accepted (D11). */
  private enabled = new Set<string>();
  private threadId: string | undefined;
  /** The rollout `thread/start` or `thread/resume` named, and its thread, for the run's end (D16, D29). */
  private rollout: { readonly file: string; readonly threadId: string } | undefined;
  /** The `CODEX_HOME` the process got, for the run's end. */
  readonly codexHome: string;
  /** The current turn. */
  private active: TurnState | undefined;
  /** Waiters for the current turn's id. */
  private idWaiters: ((id: string | undefined) => void)[] = [];
  /** Tokens by the turn id each report named. */
  private readonly spent = new Map<string, { input: number; cached: number; output: number }>();
  /** Accepted steers no turn has answered yet (D4). */
  private steers: Steer[] = [];
  /** `turn/start` was sent: a stop now interrupts the turn. */
  private turnSent = false;
  private stopped = false;
  private killed = false;
  private closing: Promise<void> | undefined;
  private afterEnd = false;
  /** While a completed turn's background clean is out: an exit not from `kill()` leaves the turn's outcome to follow. */
  private cleaning = false;
  /** That exit, the session's transient error once the turn's outcome is out. */
  private exitedWhileCleaning: Exit | undefined;
  private over = false;
  private interruptTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(spec: SessionSpec, input: HarnessInput, deps: CodexDeps) {
    this.spec = spec;
    this.codexHome =
      spec.childEnv?.['CODEX_HOME'] || process.env['CODEX_HOME'] || join(homedir(), '.codex');
    try {
      this.transport = deps.transport(
        spec.childEnv === undefined ? {} : { childEnv: spec.childEnv },
      );
    } catch (error) {
      this.fail(new AgentError('unknown', messageOf(error)));
      return;
    }
    const transport = this.transport;
    transport.onNotification((method, params) => this.onNotification(method, params));
    transport.onRequest((method, params) => this.onRequest(method, params));
    transport.onExit((exit) => this.onExit(exit));
    void this.run(transport, input);
  }

  message(input: HarnessInput): Promise<boolean> {
    if (!this.acceptsInput() || this.active === undefined) return Promise.resolve(false);
    return this.steer(input);
  }

  turn(input: HarnessInput): void {
    if (!this.acceptsInput() || !this.afterEnd) return;
    this.afterEnd = false;
    this.startTurn(input, randomUUID());
  }

  interrupt(): void {
    if (this.over || this.killed) return;
    if (!this.turnSent) {
      // Before `turn/start`: nothing further is sent, and the attempt ends before the acknowledgement (D20).
      this.stopped = true;
      this.fail(new AgentError('aborted', 'stopped before the first turn'));
      return;
    }
    if (this.interruptTimer !== undefined) return;
    this.interruptTimer = setTimeout(() => this.transport?.kill(), STOP_TIMEOUT_MS);
    // `turn/start` was sent, so there is a current turn.
    void this.sendInterrupt(this.active!);
  }

  /** `turn/interrupt` once the turn's id is known; the timer set at `interrupt()` kills a turn it does not end. */
  private async sendInterrupt(current: TurnState): Promise<void> {
    const turnId = await this.turnId(current);
    if (turnId === undefined || this.threadId === undefined || this.over) return;
    try {
      await this.transport?.request('turn/interrupt', { threadId: this.threadId, turnId });
    } catch {
      // It hangs or fails on a finished turn: the 5 s kill ends the session (D20).
    }
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    if (!this.turnSent && !this.over)
      this.fail(new AgentError('aborted', 'killed before the first turn'));
    this.transport?.kill();
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    const transport = this.transport;
    if (transport === undefined || this.killed || transport.exited) {
      this.closing = Promise.resolve();
      this.clearTimer();
      this.end();
      return this.closing;
    }
    this.closing = new Promise<void>((resolve) => {
      transport.onExit(() => resolve());
      const timer = setTimeout(() => transport.kill(), STOP_TIMEOUT_MS);
      transport.onExit(() => clearTimeout(timer));
      transport.endInput();
    });
    return this.closing;
  }

  private acceptsInput(): boolean {
    return this.threadId !== undefined && !this.over && !this.killed && !this.closing;
  }

  private emit(event: HarnessEvent): void {
    if (!this.over) this.events.push(event);
  }

  /**
   * Reports the session's one error, with the tokens the turn it cut off had counted and no `turnEnd` carried (D17):
   * Codex reports them after each completed model call and never a cost.
   */
  private fail(error: AgentError): void {
    const cut = this.active;
    const usage = cut === undefined || cut.reported ? undefined : this.usageOf(cut);
    const counted = usage !== undefined && usage.input + usage.cached + usage.output > 0;
    this.emit({ type: 'error', error, ...(counted ? { usage } : {}) });
    this.end();
  }

  private end(): void {
    if (this.over) return;
    this.over = true;
    this.events.end();
    for (const waiter of this.idWaiters) waiter(undefined);
    this.idWaiters = [];
  }

  private clearTimer(): void {
    if (this.interruptTimer !== undefined) clearTimeout(this.interruptTimer);
    this.interruptTimer = undefined;
  }

  /** True while the attempt may go on: no stop, kill or close came during the last await. */
  private live(): boolean {
    return !this.over && !this.stopped && !this.killed && !this.closing;
  }

  private async run(transport: CodexTransport, input: HarnessInput): Promise<void> {
    try {
      await transport.request('initialize', {
        clientInfo: { name: PACKAGE, title: null, version: VERSION },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      if (!this.live()) return;
      transport.notify('initialized');
      const account = (await transport.request('account/read', { refreshToken: false })) as {
        account?: { type?: string } | null;
      } | null;
      if (!this.live()) return;
      if (account?.account?.type !== 'chatgpt') {
        this.fail(
          new AgentError(
            'auth',
            `the Codex login is not a ChatGPT subscription (${account?.account?.type ?? 'no login'})`,
          ),
        );
        return;
      }
      const refusal = await this.checkModel(transport);
      if (!this.live()) return;
      if (refusal !== undefined) {
        this.fail(refusal);
        return;
      }
      const inherited = inheritedServers(
        await transport.request('config/read', { cwd: this.cwd, includeLayers: false }),
      );
      if (!this.live()) return;
      this.enabled = enabledServers(this.spec, inherited);
      const resumeId = this.spec.resumeId;
      const answer = (await transport.request(
        resumeId === undefined ? 'thread/start' : 'thread/resume',
        resumeId === undefined
          ? startParams(this.spec, { inherited, cwd: this.cwd })
          : resumeParams(this.spec, { inherited, cwd: this.cwd }, resumeId),
      )) as { thread: { id: string; path: string | null } };
      const { id, path } = answer.thread;
      // Only a thread this run created, or the one it asked to resume, is the run's end's to remove (D16, D29).
      const own = resumeId === undefined || id === resumeId;
      this.rollout = path === null || !own ? undefined : { file: path, threadId: id };
      if (!this.live()) return;
      // The id Codex returned, whatever was asked: the core checks a resume's id (D29 S11).
      this.threadId = id;
      this.emit({ type: 'acknowledged', sessionId: id });
      this.startTurn(input, randomUUID());
    } catch (error) {
      if (!this.live()) return;
      this.fail(requestError(error, 'the session start'));
    }
  }

  /** The model check (D15): every `model/list` page, hidden models included, matched on `Model.model`. */
  private async checkModel(transport: CodexTransport): Promise<AgentError | undefined> {
    let cursor: string | null = null;
    let found: Model | undefined;
    try {
      do {
        const page = (await transport.request('model/list', {
          includeHidden: true,
          ...(cursor === null ? {} : { cursor }),
        })) as { data: Model[]; nextCursor: string | null };
        if (!this.live()) return undefined;
        found = page.data.find((model) => model.model === this.spec.model);
        cursor = page.nextCursor;
      } while (found === undefined && cursor !== null);
    } catch (error) {
      return new AgentError('transient', `Codex did not list its models: ${messageOf(error)}`);
    }
    if (found === undefined)
      return new AgentError('invalid', `Codex does not list the model ${this.spec.model}`);
    const effort = this.spec.effort;
    if (
      effort !== undefined &&
      !found.supportedReasoningEfforts.some((option) => option.reasoningEffort === effort)
    )
      return new AgentError(
        'invalid',
        `the Codex model ${this.spec.model} does not take effort ${effort}`,
      );
    return undefined;
  }

  private startTurn(input: HarnessInput, clientId: string): void {
    const transport = this.transport!;
    const current = newTurn();
    this.active = current;
    this.turnSent = true;
    void this.sendTurn(transport, current, { input, clientId });
  }

  private async sendTurn(
    transport: CodexTransport,
    current: TurnState,
    message: { input: HarnessInput; clientId: string },
  ): Promise<void> {
    try {
      const answer = (await transport.request('turn/start', {
        threadId: this.threadId,
        input: userInput(message.input),
        clientUserMessageId: message.clientId,
        ...turnParams(this.spec),
      })) as { turn?: { id?: string } };
      this.setTurnId(current, answer.turn?.id);
    } catch (error) {
      if (!this.over && !this.closing) this.fail(requestError(error, 'turn/start'));
    }
  }

  /** The tokens of the model calls the vendor reported under this turn's id (`ThreadTokenUsageUpdatedNotification.turnId`). */
  private usageOf(current: TurnState): { input: number; cached: number; output: number } {
    const spent = current.id === undefined ? undefined : this.spent.get(current.id);
    return { input: spent?.input ?? 0, cached: spent?.cached ?? 0, output: spent?.output ?? 0 };
  }

  private setTurnId(current: TurnState, id: string | undefined): void {
    if (id === undefined || current.id !== undefined) return;
    current.id = id;
    if (current !== this.active) return;
    for (const waiter of this.idWaiters) waiter(id);
    this.idWaiters = [];
  }

  /** The turn's id once `TurnStartResponse` or `turn/started` gives it; undefined if the session ends first. */
  private turnId(current: TurnState): Promise<string | undefined> {
    if (current.id !== undefined) return Promise.resolve(current.id);
    if (this.over) return Promise.resolve(undefined);
    return new Promise((resolve) => this.idWaiters.push(resolve));
  }

  private async steer(input: HarnessInput): Promise<boolean> {
    const current = this.active!;
    const turnId = await this.turnId(current);
    if (turnId === undefined || current !== this.active || this.afterEnd || !this.acceptsInput())
      return false;
    const id = randomUUID();
    try {
      await this.transport!.request('turn/steer', {
        threadId: this.threadId,
        input: userInput(input),
        expectedTurnId: turnId,
        clientUserMessageId: id,
      });
    } catch {
      // `-32600` with no active turn, `activeTurnNotSteerable` or a turn-id mismatch: the core queues it (D4).
      return false;
    }
    this.steers.push({ id, input });
    return true;
  }

  private onNotification(method: string, params: unknown): void {
    const p = params as { threadId?: string; turnId?: string; turn?: Turn } | undefined;
    if (this.over || this.threadId === undefined) return;
    if (p?.threadId !== undefined && p.threadId !== this.threadId) return;
    // The thread's id is set in the same task as its first `turn/start`, so there is a current turn.
    const current = this.active!;
    if (method === 'thread/tokenUsage/updated') {
      // Counted under the turn the report names, never under the current one: a resumed thread replays its
      // previous turn's report before the new turn's id is known, and that turn's tokens are logged already. One
      // that follows its turn's `turn/completed` is still counted: the turn end goes out after the clean.
      const { turnId, tokenUsage } = params as ThreadTokenUsageUpdatedNotification;
      const { last } = tokenUsage;
      const spent = this.spent.get(turnId) ?? { input: 0, cached: 0, output: 0 };
      spent.input += last.inputTokens - last.cachedInputTokens;
      spent.cached += last.cachedInputTokens;
      spent.output += last.outputTokens;
      this.spent.set(turnId, spent);
      return;
    }
    if (current.done) return;
    switch (method) {
      case 'turn/started':
        this.setTurnId(current, p?.turn?.id);
        return;
      case 'item/agentMessage/delta': {
        const delta = (params as { delta?: string }).delta;
        if (typeof delta === 'string' && delta !== '') this.emit({ type: 'text', delta });
        return;
      }
      case 'item/started':
      case 'item/completed':
        this.onItem(current, (params as { item: ThreadItem }).item, method === 'item/completed');
        return;
      case 'turn/completed':
        void this.onCompleted(current, p!.turn!);
        return;
      default:
        // `error` with `willRetry: true` is the vendor's own retry (D6); without, `turn/completed` carries the error.
        return;
    }
  }

  private onItem(current: TurnState, item: ThreadItem, completed: boolean): void {
    if (!current.items.some((seen) => seen.id === item.id))
      current.items.push({
        id: item.id,
        type: item.type,
        clientId: item.type === 'userMessage' ? item.clientId : null,
      });
    if (completed && item.type === 'agentMessage') current.text = item.text;
  }

  /** Whether the turn answered the steer: an output item follows its `userMessage` item (D4). */
  private answered(current: TurnState, steer: Steer): boolean {
    const at = current.items.findIndex(
      (item) => item.type === 'userMessage' && item.clientId === steer.id,
    );
    return at >= 0 && current.items.slice(at + 1).some((item) => OUTPUT_ITEMS.has(item.type));
  }

  private async onCompleted(current: TurnState, turn: Turn): Promise<void> {
    current.done = true;
    this.setTurnId(current, turn.id);
    // An interrupt's kill timer runs on through the clean, so a hung clean cannot hold a stop (D20).
    await this.cleanBackground();
    this.clearTimer();
    if (this.over) return;
    if (turn.status === 'interrupted') {
      this.fail(new AgentError('aborted', 'the Codex turn was interrupted'));
      return;
    }
    if (turn.status === 'failed') {
      let resetsAt: string | undefined;
      if (isUsageLimit(turn.error)) {
        try {
          resetsAt = latestReset(
            (await this.transport!.request(
              'account/rateLimits/read',
              {},
            )) as GetAccountRateLimitsResponse,
          );
        } catch {
          resetsAt = undefined;
        }
      }
      this.fail(turnError(turn.error, resetsAt));
      return;
    }
    this.steers = this.steers.filter((steer) => !this.answered(current, steer));
    const resend = this.steers.shift();
    if (resend === undefined) this.afterEnd = true;
    // The app-server exited during the clean: the turn ends as it ended, with no next turn to continue into, and the
    // exit is then the session's transient error.
    const exited = this.exitedWhileCleaning;
    current.reported = true;
    this.emit({
      type: 'turnEnd',
      text: current.text,
      usage: this.usageOf(current),
      cost: { source: 'unknown' },
      continues: resend !== undefined && exited === undefined,
    });
    if (exited !== undefined) {
      this.fail(exitError(exited));
      return;
    }
    // An accepted steer no turn answered is the next turn: the vendor-turn path (D4).
    if (resend !== undefined) this.startTurn(resend.input, resend.id);
  }

  /**
   * Stops the thread's background terminals before the core sees the turn end: a yielded `exec_command` outlives
   * `turn/completed` and no config refused it on 0.157.1, where it was measured (D29 Phase 4 execution); the clean
   * stays on the pinned 0.169.0.
   */
  private async cleanBackground(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => (timer = setTimeout(resolve, STOP_TIMEOUT_MS)));
    // A refused clean, or one unanswered within STOP_TIMEOUT_MS, leaves nothing the turn's end could do better; the
    // turn ends as it would have. A process that exits meanwhile rejects the request.
    const clean = this.transport!.request('thread/backgroundTerminals/clean', {
      threadId: this.threadId,
    }).then(
      () => undefined,
      () => undefined,
    );
    this.cleaning = true;
    await Promise.race([clean, limit]);
    this.cleaning = false;
    clearTimeout(timer);
  }

  private onRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'item/tool/call':
        return this.callTool(params as { callId: string; tool: string; arguments: unknown });
      case 'mcpServer/elicitation/request': {
        const p = params as {
          serverName?: string;
          _meta?: { codex_approval_kind?: unknown } | null;
        };
        const toolCall = p._meta?.codex_approval_kind === 'mcp_tool_call';
        const accept = toolCall && p.serverName !== undefined && this.enabled.has(p.serverName);
        return Promise.resolve({
          action: accept ? 'accept' : 'decline',
          content: null,
          _meta: null,
        });
      }
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        return Promise.resolve({ decision: 'decline' });
      case 'item/permissions/requestApproval':
        return Promise.resolve({
          permissions: { network: { enabled: false }, fileSystem: { read: [], write: [] } },
          scope: 'turn',
        });
      case 'item/tool/requestUserInput':
        return Promise.resolve({ answers: {} });
      case 'applyPatchApproval':
      case 'execCommandApproval':
        return Promise.resolve({ decision: { denied: { rejection: REJECTION } } });
      case 'account/chatgptAuthTokens/refresh':
        return Promise.reject(
          new RpcFailure(
            NOT_OURS,
            `${PACKAGE} holds no ChatGPT tokens: the login is the CLI's own`,
          ),
        );
      case 'attestation/generate':
        return Promise.reject(
          new RpcFailure(NOT_OURS, `${PACKAGE} requested no attestation at initialize`),
        );
      case 'currentTime/read':
        return Promise.resolve({ currentTimeAt: Math.floor(Date.now() / 1000) });
      default:
        return Promise.reject(new RpcFailure(-32601, `${PACKAGE} does not answer ${method}`));
    }
  }

  private async callTool(params: {
    callId: string;
    tool: string;
    arguments: unknown;
  }): Promise<unknown> {
    const result = await this.spec.tools.call({
      callId: params.callId,
      name: params.tool,
      args: params.arguments ?? {},
    });
    return { contentItems: [{ type: 'inputText', text: result.text }], success: result.ok };
  }

  private onExit(exit: Exit): void {
    this.clearTimer();
    if (this.closing || this.over) {
      this.end();
      return;
    }
    if (this.cleaning && !this.killed) {
      this.exitedWhileCleaning = exit;
      return;
    }
    this.fail(exitError(exit));
  }

  /** What the run's end removes for this session: its rollout, unless the agent keeps transcripts (D16, D29). */
  removal():
    { readonly file: string; readonly home: string; readonly threadId: string } | undefined {
    if (this.spec.keepTranscript || this.rollout === undefined) return undefined;
    return { ...this.rollout, home: this.codexHome };
  }
}

/** An app-server exit the session did not ask for: transient (D12). */
function exitError(exit: Exit): AgentError {
  const how =
    exit.error !== undefined
      ? `did not start: ${exit.error}`
      : `exited (${exit.signal === null ? `code ${String(exit.code)}` : `signal ${exit.signal}`})`;
  return new AgentError('transient', `the Codex app-server ${how}`);
}

/** The rollout path, refused unless it is a `.jsonl` file under `<CODEX_HOME>/sessions/` named for the thread. */
export function checkedRollout(file: string, home: string, threadId: string): string {
  const under = relative(join(home, 'sessions'), file);
  const name = basename(file);
  if (
    threadId === '' ||
    !isAbsolute(file) ||
    under === '' ||
    under.startsWith('..') ||
    isAbsolute(under) ||
    !name.endsWith(`${threadId}.jsonl`)
  )
    throw new Error(`${JSON.stringify(file)} is not this thread's rollout`);
  return file;
}

export function createCodexHarness(deps: CodexDeps): HarnessFactory {
  return () => {
    const sessions: CodexSession[] = [];
    return {
      start: (spec, input): HarnessSession => {
        const refusal = detailRefusal('codex', input);
        if (refusal !== undefined) return refusedSession(refusal);
        const session = new CodexSession(spec, input, deps);
        sessions.push(session);
        return session;
      },
      // The run's end: each recorded rollout, with no eventLogDir (D16, D29). Each removal is tried; the first failure
      // rejects, as Claude's does.
      end: (): Promise<void> => {
        let failure: Error | undefined;
        for (const session of sessions) {
          const removal = session.removal();
          if (removal === undefined) continue;
          try {
            rmSync(checkedRollout(removal.file, removal.home, removal.threadId), { force: true });
          } catch (error) {
            failure ??= error as Error;
          }
        }
        return failure === undefined ? Promise.resolve() : Promise.reject(failure);
      },
    };
  };
}
