// The contract suite's frame (D3): one suite, written against the harness contract and, for a provider serving
// `image`, the media-provider contract, run on recordings in CI and on the real vendor live. Every case is registered top-level as `<adapter> <case>`, or `<adapter> <case> refused by
// design: <frame or reason>`; the cases run plus the cases refused equal every case of the adapter's kind.
import { expect, it } from 'vitest';

import { createAgentFrom, type AgentConfig } from '../../src/agent.js';
import { resetBreaker } from '../../src/breaker.js';
import type {
  HarnessDeclaration,
  HarnessEvent,
  HarnessFactory,
  HarnessSession,
  Registry,
} from '../../src/contracts.js';
import { defaults } from '../../src/declarations/defaults.js';
import { AgentError } from '../../src/errors.js';
import type { LogEvent, RunStreamEvent } from '../../src/events.js';
import { serverInternals } from '../../src/host.server.js';
import { onEvent } from '../../src/log.js';
import { filterTable } from '../../src/routing.js';
import type {
  ByDesign,
  ByDesignEntry,
  CaseContext,
  CaseInternals,
  ContractAdapter,
  ContractCase,
  MediaCase,
  MediaContext,
  MediaContractAdapter,
  Mode,
  Seen,
  SeenEvent,
  Trigger,
  Triggers,
} from './cases/case.js';
import { cases as allCases } from './cases/index.js';
import { saveCapture, writeRecording } from './record.js';

/** The category a case's children are created on: one cell, the case's exact model. */
export const CONTRACT_CATEGORY = 'contract';

export type {
  ByDesign,
  ContractAdapter,
  MediaContractAdapter,
  Mode,
  Triggers,
} from './cases/case.js';

/** Live cases run only under `AGENT_LIVE=1`; each is registered with `it.skipIf(!live)`, in that one form. */
export const live = process.env['AGENT_LIVE'] === '1';

export interface SuiteOptions {
  /** The adapter's own list, `tests/contract/by-design/<adapter>.ts`, which both its contract files pass. */
  readonly byDesign: ByDesign;
  /** Live only: what provokes `error-auth`, `error-invalid`, `retry-transient` and `error-transient` (D3). */
  readonly triggers?: Triggers;
  /** A case's own test timeout in ms, by case name, where the vendor's real code must wait in it. */
  readonly timeouts?: Readonly<Record<string, number>>;
}

export interface TriggerProblem {
  readonly case: string;
  readonly problem:
    'neither a trigger nor a byDesign entry' | 'both a trigger and a byDesign entry';
}

/** Every trigger case with no trigger and no `byDesign` entry, or with both (D3). */
export function missingTriggers(
  cases: readonly Pick<ContractCase, 'name' | 'trigger'>[],
  byDesign: ByDesign,
  triggers: Triggers,
): TriggerProblem[] {
  return cases.flatMap((c): TriggerProblem[] => {
    if (c.trigger !== true) return [];
    const triggered = Object.hasOwn(triggers, c.name) && triggers[c.name] !== undefined;
    const listed = byDesign.some((entry) => entry.case === c.name);
    if (triggered && listed)
      return [{ case: c.name, problem: 'both a trigger and a byDesign entry' as const }];
    if (!triggered && !listed)
      return [{ case: c.name, problem: 'neither a trigger nor a byDesign entry' as const }];
    return [];
  });
}

/** A harness declaration's cases are text cases; a provider serving `image` takes the media cases (Phase 8). */
export function kindOf(
  declaration: HarnessDeclaration | { readonly serves: readonly string[] },
): 'text' | 'media' | undefined {
  if (!('serves' in declaration)) return 'text';
  return declaration.serves.includes('image') ? 'media' : undefined;
}

export type Planned =
  | { readonly name: string; readonly action: 'run'; readonly case: ContractCase }
  | {
      readonly name: string;
      readonly action: 'refuse';
      readonly case: ContractCase;
      readonly needs: string;
    }
  | {
      readonly name: string;
      readonly action: 'by-design';
      readonly case: ContractCase;
      readonly entry: ByDesignEntry;
    }
  | {
      readonly name: string;
      readonly action: 'fail';
      readonly case: ContractCase;
      readonly message: string;
    };

/** What the suite registers for each case of the adapter's kind. Throws on a `byDesign` list that names no case. */
export function planCases(
  adapter: Pick<ContractAdapter | MediaContractAdapter, 'declaration'>,
  mode: Mode,
  options: SuiteOptions & { readonly cases?: readonly ContractCase[] },
): Planned[] {
  const cases = options.cases ?? allCases;
  const id = adapter.declaration.id;
  const ofKind = cases.filter((c) => c.kind === kindOf(adapter.declaration));
  const seen = new Set<string>();
  for (const entry of options.byDesign) {
    if (!ofKind.some((c) => c.name === entry.case))
      throw new Error(`${id} byDesign names no ${kindOf(adapter.declaration)} case: ${entry.case}`);
    if (seen.has(entry.case)) throw new Error(`${id} byDesign lists ${entry.case} twice`);
    seen.add(entry.case);
  }
  const problems =
    mode === 'live' ? missingTriggers(ofKind, options.byDesign, options.triggers ?? {}) : [];
  return ofKind.map((c): Planned => {
    const name = `${id} ${c.name}`;
    const entry = options.byDesign.find((e) => e.case === c.name);
    const problem = problems.find((p) => p.case === c.name);
    if (problem)
      return { name, action: 'fail', case: c, message: `${name}: ${problem.problem} (D3)` };
    if (entry?.reason === 'does not arise') {
      return {
        name: `${name} refused by design: ${entry.why}`,
        action: 'by-design',
        case: c,
        entry,
      };
    }
    if (entry?.reason === 'cannot be provoked' && mode === 'live') {
      return {
        name: `${name} refused by design: ${entry.frame}`,
        action: 'by-design',
        case: c,
        entry,
      };
    }
    const declaration = adapter.declaration;
    // A capability is a harness's: a media case has none to need.
    const unmet =
      'serves' in declaration ? undefined : (c.needs ?? []).find((need) => !need.met(declaration));
    // A refusal is a visible result, by name and capability, never a silent pass (D29).
    if (unmet)
      return {
        name: `${name} refused: ${unmet.capability}`,
        action: 'refuse',
        case: c,
        needs: unmet.capability,
      };
    return { name, action: 'run', case: c };
  });
}

/** Wraps the adapter's harness: applies a trigger, records starts, events and closes, and calls the hooks (D3). */
function wrap(
  factory: HarnessFactory,
  seen: Seen,
  hooks: {
    atAcknowledged: (() => void | Promise<void>)[];
    atEvent: ((seen: SeenEvent) => void | Promise<void>)[];
    trigger: Trigger | undefined;
    vendorPid: () => number;
    /** A hook's failure, kept for the case to rethrow: thrown inside the events, it would end the session. */
    failures: unknown[];
    /** Set to the latest start's first-output callback: the adapter's report goes to the attempt in flight. */
    output: { current: () => Promise<void> };
  },
): HarnessFactory {
  let acknowledgedSeen = false;
  let sessions = 0;
  const guarded = async (fn: () => void | Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (error) {
      hooks.failures.push(error);
    }
  };
  return (context) => {
    const harness = factory(context);
    return {
      start(spec, input) {
        let started = spec;
        if (hooks.trigger && 'before' in hooks.trigger) {
          const changed = hooks.trigger.before(spec);
          started = { ...(changed.spec ?? spec) };
          if (changed.env)
            started = { ...started, childEnv: { ...started.childEnv, ...changed.env } };
        }
        seen.starts.push({ spec: started, input });
        const index = sessions++;
        const call = (name: (typeof seen.calls)[number]['call'], accepted?: boolean) =>
          void seen.calls.push({
            session: index,
            call: name,
            ...(accepted === undefined ? {} : { accepted }),
          });
        call('start');
        const during = (at: 'acknowledged' | 'output') =>
          guarded(() => {
            const trigger = hooks.trigger;
            if (trigger && 'during' in trigger)
              return trigger.during({ at, spec: started, vendorPid: hooks.vendorPid });
          });
        // Each attempt's first output, once: the adapter's report or its first text or turn end, whichever is first.
        let outputReached = false;
        const output = async (): Promise<void> => {
          if (outputReached) return;
          outputReached = true;
          await during('output');
        };
        hooks.output.current = output;
        const session = harness.start(started, input);
        const events = async function* (): AsyncIterable<HarnessEvent> {
          for await (const event of session.events) {
            seen.events.push(event.type);
            await guarded(async () => {
              for (const fn of hooks.atEvent) await fn({ event, session, index });
            });
            if (event.type === 'acknowledged') {
              if (!acknowledgedSeen) {
                acknowledgedSeen = true;
                await guarded(async () => {
                  for (const fn of hooks.atAcknowledged) await fn();
                });
              }
              // The event goes on to the core even when the hook killed the vendor process (D3).
              await during('acknowledged');
            }
            if (event.type === 'text' || event.type === 'turnEnd') await output();
            yield event;
          }
        };
        const wrapped: HarnessSession = {
          events: events(),
          message: async (next) => {
            const accepted = await session.message(next);
            call('message', accepted);
            return accepted;
          },
          turn: (next) => {
            call('turn');
            session.turn(next);
          },
          interrupt: () => {
            call('interrupt');
            session.interrupt();
          },
          kill: () => {
            call('kill');
            session.kill();
          },
          close: () => {
            const record: Seen['closes'][number] = { settled: false };
            seen.closes.push(record);
            const settle = () => void (record.settled = true);
            const closing = session.close();
            void closing.then(settle, settle);
            return closing;
          },
        };
        return wrapped;
      },
      // The run's end goes to the adapter unchanged (D16, D29).
      ...(harness.end === undefined ? {} : { end: () => harness.end!() }),
    };
  };
}

/** Runs one planned case on a fresh agent, wrapping the adapter's harness for the case. */
export interface CaseDirs {
  /** Test seams: where record mode and the docs-frame capture write. */
  readonly recordings?: string;
  readonly captured?: string;
}

export interface RunCaseInput {
  readonly adapter: ContractAdapter | MediaContractAdapter;
  readonly mode: Mode;
  readonly planned: Planned;
  readonly options: SuiteOptions;
  readonly dirs?: CaseDirs;
  /** Test seam: each logged event, as the agent's sink receives it. */
  readonly onLogged?: (event: LogEvent) => void;
}

export async function runCase(input: RunCaseInput): Promise<void> {
  const { mode, planned, options, dirs = {}, onLogged } = input;
  if (planned.action === 'fail') throw new Error(planned.message);
  if (planned.action === 'by-design') return;
  if ('media' in input.adapter) {
    if (planned.case.kind !== 'media') throw new Error(`${planned.name} is not a media case`);
    return runMediaCase({ adapter: input.adapter, mode, c: planned.case, options, dirs });
  }
  const adapter = input.adapter;
  const c = planned.case;
  if (c.kind !== 'text') throw new Error(`${planned.name} is not a text case`);
  const seen: Seen = { logged: [], starts: [], events: [], closes: [], calls: [] };
  const atAcknowledged: (() => void | Promise<void>)[] = [];
  const atEvent: ((seen: SeenEvent) => void | Promise<void>)[] = [];
  const vendorPid = (): number => {
    const pids = adapter.vendorPids?.() ?? [];
    expect(pids, `${adapter.declaration.id} ${c.name}: exactly one vendor pid`).toHaveLength(1);
    return pids[0]!;
  };
  const id = adapter.declaration.id;
  const failures: unknown[] = [];
  const made = adapter.harness(c.name, mode);
  if ('missing' in made) throw new Error(`${id} ${c.name}: no recording, ${made.missing}`);
  const trigger = mode === 'live' ? options.triggers?.[c.name] : undefined;
  const output = { current: () => Promise.resolve() };
  adapter.watchOutput?.(() => void output.current());
  const factory = wrap(made, seen, {
    atAcknowledged,
    atEvent,
    trigger,
    vendorPid,
    failures,
    output,
  });
  const build = adapter.build ?? 'server';
  const table = {
    [CONTRACT_CATEGORY]: {
      kind: 'text' as const,
      cells: [{ harness: id, model: adapter.model, effort: adapter.effort ?? 'low', priority: 0 }],
    },
  };
  const ctx: CaseContext = {
    adapter,
    mode,
    model: {
      harness: id,
      id: adapter.model,
      ...(adapter.effort ? { effort: adapter.effort } : {}),
    },
    category: CONTRACT_CATEGORY,
    seen,
    agent: (config: Partial<AgentConfig> = {}, internals: CaseInternals = {}) => {
      const registry: Registry = {
        build,
        harnesses: [adapter.declaration],
        providers: adapter.providers ?? [],
        adapters: { [id]: factory },
        table,
        routes: filterTable(table, [adapter.declaration], build),
      };
      return createAgentFrom(
        registry,
        {
          harnesses: { [id]: { auth: adapter.auth } },
          ...config,
          eventLog: [
            onEvent((event) => {
              seen.logged.push(event);
              // A live run's reading, on the vendor alone: what each turn logged, by case.
              if (live && mode === 'live' && event.type === 'turn.finished')
                console.log(
                  `${id} ${c.name} turn.finished ${event.outcome}${event.retry ? ' (retried)' : ''} usage ${JSON.stringify(event.usage)}`,
                );
              onLogged?.(event);
            }),
            ...(config.eventLog ?? []),
          ],
        },
        { ...serverInternals(), ...internals },
      );
    },
    collect: async (run) => {
      const events: RunStreamEvent[] = [];
      for await (const event of run) {
        if (event.type === 'done' || event.type === 'error') {
          for (const close of seen.closes) close.settledBeforeFinal = close.settled;
        }
        events.push(event);
      }
      return events;
    },
    atAcknowledged: (fn) => void atAcknowledged.push(fn),
    atEvent: (fn) => void atEvent.push(fn),
    vendorPid,
  };
  resetBreaker();
  try {
    if (planned.action === 'refuse') {
      const need = (c.needs ?? []).find((n) => n.capability === planned.needs)!;
      if (need.attempt === undefined) {
        // Refused by the declaration: the core has no call to refuse (see `Need`).
        expect(need.met(adapter.declaration)).toBe(false);
        return;
      }
      let thrown: unknown;
      try {
        need.attempt(ctx);
      } catch (error) {
        thrown = error;
      }
      expect(
        thrown,
        `${id} ${c.name}: the core must refuse it, naming "${planned.needs}"`,
      ).toBeInstanceOf(AgentError);
      expect(thrown).toMatchObject({
        kind: 'invalid',
        message: expect.stringContaining(planned.needs) as unknown,
      });
      return;
    }
    try {
      await c.run(ctx);
    } finally {
      // A hook's failure is the cause of whatever the case then saw, so it is the one reported.
      if (failures.length > 0)
        throw failures[0] instanceof Error ? failures[0] : new Error(String(failures[0]));
    }
    if (mode === 'live' && process.env['AGENT_RECORD'] === '1') record(adapter, c, dirs.recordings);
  } finally {
    if (mode === 'live') capture({ adapter, seen, byDesign: options.byDesign, dir: dirs.captured });
    adapter.watchOutput?.(() => undefined);
    resetBreaker();
  }
}

const WRONG_KEY = 'wrong-key-0';

/** Runs one media case on the adapter's provider: its calls themselves, with no agent between (D3). */
async function runMediaCase(input: {
  readonly adapter: MediaContractAdapter;
  readonly mode: Mode;
  readonly c: MediaCase;
  readonly options: SuiteOptions;
  readonly dirs: CaseDirs;
}): Promise<void> {
  const { adapter, mode, c, options, dirs } = input;
  const id = adapter.declaration.id;
  const made = adapter.media(c.name, mode);
  if ('missing' in made) throw new Error(`${id} ${c.name}: no recording, ${made.missing}`);
  const request = {
    kind: 'image' as const,
    endpoint: adapter.endpoint,
    ...(adapter.effort ? { effort: adapter.effort } : {}),
  };
  const ctx: MediaContext = {
    mode,
    provider: made.provider,
    access: { apiKey: adapter.auth.apiKey },
    wrongAccess: { apiKey: WRONG_KEY },
    request: { ...request, input: adapter.input },
    refusedRequest: { ...request, input: adapter.refusedInput },
    pollMs: mode === 'live' ? defaults.mediaPollMs : 0,
    sent: () => made.sent(),
  };
  try {
    await c.run(ctx);
    // A replay that met a request its recording does not hold is a failure, whatever the case then saw.
    expect(made.problems?.() ?? [], `${id} ${c.name}: the replay`).toEqual([]);
    if (mode === 'live' && process.env['AGENT_RECORD'] === '1') record(adapter, c, dirs.recordings);
  } finally {
    if (mode === 'live') captureMedia({ adapter, byDesign: options.byDesign, dir: dirs.captured });
  }
}

/** Any live run: an error reply whose case replays from a docs frame saves the real frame (D3). */
function captureMedia(input: {
  readonly adapter: MediaContractAdapter;
  readonly byDesign: ByDesign;
  readonly dir: string | undefined;
}): void {
  const { adapter, byDesign, dir } = input;
  const met = adapter.errorFrame?.();
  if (met === undefined) return;
  for (const entry of byDesign) {
    if (entry.reason !== 'cannot be provoked') continue;
    const docsCase = allCases.find((candidate) => candidate.name === entry.case);
    if (docsCase?.errorKind !== met.kind) continue;
    saveCapture({
      adapter: adapter.declaration.id,
      caseName: entry.case,
      frame: met.frame,
      liveKeys: [adapter.auth.apiKey],
      ...(dir === undefined ? {} : { dir }),
    });
  }
}

/** Record mode: writes the case's recording, scrubbed, or fails naming why it was not written. */
function record(
  adapter: ContractAdapter | MediaContractAdapter,
  c: ContractCase,
  dir: string | undefined,
): void {
  const made = adapter.recorded?.();
  if (made === undefined)
    throw new Error(`${adapter.declaration.id} ${c.name}: the adapter recorded nothing`);
  const result = writeRecording({
    adapter: adapter.declaration.id,
    caseName: c.name,
    ...made,
    liveKeys: typeof adapter.auth === 'object' ? [adapter.auth.apiKey] : [],
    ...(dir === undefined ? {} : { dir }),
  });
  if (!result.written)
    throw new Error(`${adapter.declaration.id} ${c.name}: recording not written: ${result.reason}`);
}

/** Any live run: an error whose case replays from a docs frame saves the real frame for the record step (D3). */
function capture(input: {
  readonly adapter: ContractAdapter;
  readonly seen: Seen;
  readonly byDesign: ByDesign;
  readonly dir: string | undefined;
}): void {
  const { adapter, seen, byDesign, dir } = input;
  const stopped = [...seen.logged].reverse().find((event) => event.type === 'run.stopped');
  const kind = stopped?.type === 'run.stopped' ? stopped.error?.kind : undefined;
  if (kind === undefined) return;
  const frame = adapter.errorFrame?.();
  if (frame === undefined) return;
  for (const entry of byDesign) {
    if (entry.reason !== 'cannot be provoked') continue;
    const docsCase = allCases.find((candidate) => candidate.name === entry.case);
    if (docsCase?.errorKind !== kind) continue;
    saveCapture({
      adapter: adapter.declaration.id,
      caseName: entry.case,
      frame,
      liveKeys: typeof adapter.auth === 'object' ? [adapter.auth.apiKey] : [],
      ...(dir === undefined ? {} : { dir }),
    });
  }
}

/** Registers every case of the adapter's kind, top-level (D3). */
export function contractSuite(
  adapter: ContractAdapter | MediaContractAdapter,
  mode: Mode,
  options: SuiteOptions,
): void {
  const register = mode === 'live' ? it.skipIf(!live) : it;
  for (const planned of planCases(adapter, mode, options)) {
    register(
      planned.name,
      () => runCase({ adapter, mode, planned, options }),
      options.timeouts?.[planned.case.name],
    );
  }
}
