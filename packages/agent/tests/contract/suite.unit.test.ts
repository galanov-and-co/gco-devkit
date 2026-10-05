import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import type { ByDesign, ContractCase, Trigger, Triggers } from './cases/case.js';
import { cases } from './cases/index.js';
import { kindOf, live, missingTriggers, planCases, runCase, type Planned } from './suite.js';
import type { SessionSpec } from '../../src/contracts.js';
import { fakeAdapter } from '../fake/contract.js';
import { FakeHarness, fakeDeclaration } from '../fake/harness.js';
import { testProvider } from '../fake/provider.js';
import { answer, oneShot, type FakeAttempt } from '../fake/script.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-suite-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

const TRIGGER_CASES = ['retry-transient', 'error-transient', 'error-auth', 'error-invalid'];
const before = { before: (spec: SessionSpec) => ({ spec }) };
const allTriggers: Triggers = Object.fromEntries(TRIGGER_CASES.map((name) => [name, before]));
const caseNamed = (name: string) => cases.find((c) => c.name === name)!;
const plannedOf = (planned: Planned[], name: string): Planned =>
  planned.find((p) => p.case.name === name)!;

describe('the case list (D3)', () => {
  it('holds the text cases of steps 1.10, 2.10 and 4.0d, no error-unknown, each name once', () => {
    expect(cases.map((c) => c.name)).toEqual([
      'tooling-none',
      'tooling-read',
      'tooling-all',
      'tooling-full',
      'tool-args',
      'output-valid',
      'output-invalid',
      'input-text',
      'input-image',
      'ack-before-builtin',
      'error-limit',
      'error-limit-reset',
      'retry-transient',
      'error-transient',
      'error-auth',
      'error-refusal',
      'error-invalid',
      'subscription-guard',
      'release',
      'message',
      'steer-refused',
      'message-after-end',
      'wake',
      'continue',
      'continue-undelivered',
      'stop',
      'kill',
      'stop-before-output',
    ]);
    expect(cases.every((c) => c.kind === 'text')).toBe(true);
    expect(
      cases
        .filter((c) => c.trigger)
        .map((c) => c.name)
        .sort(),
    ).toEqual([...TRIGGER_CASES].sort());
  });

  it('is live only under AGENT_LIVE=1', () => {
    expect(live).toBe(process.env['AGENT_LIVE'] === '1');
  });
});

const without = (triggers: Triggers, name: string): Triggers =>
  Object.fromEntries(Object.entries(triggers).filter(([key]) => key !== name));

describe('missingTriggers (D3)', () => {
  const triggerCases = cases.filter((c) => c.trigger);

  it('returns a trigger case with neither a trigger nor a byDesign entry', () => {
    const rest = without(allTriggers, 'error-auth');
    expect(missingTriggers(triggerCases, [], rest)).toEqual([
      { case: 'error-auth', problem: 'neither a trigger nor a byDesign entry' },
    ]);
  });

  it('returns one with both', () => {
    const byDesign: ByDesign = [
      { case: 'error-invalid', reason: 'cannot be provoked', frame: 'f' },
    ];
    expect(missingTriggers(triggerCases, byDesign, allTriggers)).toEqual([
      { case: 'error-invalid', problem: 'both a trigger and a byDesign entry' },
    ]);
  });

  it('returns nothing when every trigger case has exactly one, and ignores other cases', () => {
    const rest = without(allTriggers, 'error-transient');
    const byDesign: ByDesign = [
      { case: 'error-transient', reason: 'does not arise', why: 'w' },
      { case: 'error-limit', reason: 'cannot be provoked', frame: 'f' },
    ];
    expect(missingTriggers(cases, byDesign, rest)).toEqual([]);
    expect(missingTriggers(triggerCases, [], { ...allTriggers, 'error-auth': undefined })).toEqual([
      { case: 'error-auth', problem: 'neither a trigger nor a byDesign entry' },
    ]);
  });
});

describe('planCases (D3)', () => {
  const adapter = fakeAdapter(fakeDeclaration({ id: 'fx' }));
  const byDesign: ByDesign = [
    {
      case: 'error-limit',
      reason: 'cannot be provoked',
      frame: 'recordings/fx/error-limit.json (docs)',
    },
    { case: 'release', reason: 'does not arise', why: 'runs in-process' },
  ];

  it('names each case <adapter> <case>, a by-design one with its frame or reason; run plus refused is every case', () => {
    const replay = planCases(adapter, 'replay', { byDesign });
    expect(replay).toHaveLength(cases.length);
    expect(plannedOf(replay, 'input-text')).toMatchObject({ name: 'fx input-text', action: 'run' });
    expect(plannedOf(replay, 'error-limit')).toMatchObject({
      name: 'fx error-limit',
      action: 'run',
    });
    expect(plannedOf(replay, 'release')).toMatchObject({
      name: 'fx release refused by design: runs in-process',
      action: 'by-design',
    });
    const liveRun = planCases(adapter, 'live', { byDesign, triggers: allTriggers });
    expect(liveRun).toHaveLength(cases.length);
    expect(plannedOf(liveRun, 'error-limit')).toMatchObject({
      name: 'fx error-limit refused by design: recordings/fx/error-limit.json (docs)',
      action: 'by-design',
    });
  });

  it('refuses a case whose capability the declaration lacks, naming the capability in the registered name', () => {
    const bare = fakeAdapter(
      fakeDeclaration({
        id: 'fy',
        structuredOutput: false,
        toolLevels: ['read'],
        workspace: false,
      }),
    );
    const planned = planCases(bare, 'replay', { byDesign: [] });
    expect(plannedOf(planned, 'output-valid')).toMatchObject({
      name: 'fy output-valid refused: does not support structured output',
      action: 'refuse',
      needs: 'does not support structured output',
    });
    expect(plannedOf(planned, 'tooling-all')).toMatchObject({
      name: "fy tooling-all refused: offers no 'all' built-in tools",
      action: 'refuse',
      needs: "offers no 'all' built-in tools",
    });
    expect(plannedOf(planned, 'tooling-read')).toMatchObject({ action: 'run' });
  });

  it('refuses the step-2.10 cases on a declaration without mid-turn input or steer refusal; the continue cases run on any', () => {
    const planned = planCases(
      fakeAdapter(fakeDeclaration({ id: 'fz', midTurnInput: false, steerRefusal: false })),
      'replay',
      { byDesign: [] },
    );
    const refused = (name: string) => plannedOf(planned, name).name;
    expect(['message', 'steer-refused', 'message-after-end', 'wake'].map(refused)).toEqual([
      'fz message refused: takes no mid-turn input',
      'fz steer-refused refused: takes no mid-turn input',
      'fz message-after-end refused: takes no mid-turn input',
      'fz wake refused: takes no mid-turn input',
    ]);
    // Every harness resumes its own sessions (D29 S1): the continue cases carry no capability need.
    for (const name of ['continue', 'continue-undelivered'])
      expect(plannedOf(planned, name)).toMatchObject({ name: `fz ${name}`, action: 'run' });
    const steerOnly = planCases(
      fakeAdapter(fakeDeclaration({ id: 'fs', steerRefusal: false })),
      'replay',
      { byDesign: [] },
    );
    expect(plannedOf(steerOnly, 'steer-refused')).toMatchObject({
      name: 'fs steer-refused refused: cannot report a refused steer',
      action: 'refuse',
      needs: 'cannot report a refused steer',
    });
    expect(plannedOf(steerOnly, 'message')).toMatchObject({ action: 'run' });
    for (const name of ['stop', 'kill', 'stop-before-output'])
      expect(plannedOf(planned, name)).toMatchObject({ action: 'run' });
  });

  it('live, fails a trigger case with neither or both, naming the problem; replay does not check triggers', () => {
    const planned = planCases(adapter, 'live', { byDesign: [] });
    expect(plannedOf(planned, 'error-auth')).toMatchObject({
      name: 'fx error-auth',
      action: 'fail',
      message: 'fx error-auth: neither a trigger nor a byDesign entry (D3)',
    });
    expect(plannedOf(planCases(adapter, 'replay', { byDesign: [] }), 'error-auth')).toMatchObject({
      action: 'run',
    });
  });

  it('throws on a byDesign entry naming no case of the kind, or a case twice', () => {
    expect(() =>
      planCases(adapter, 'replay', {
        byDesign: [{ case: 'media-submit', reason: 'does not arise', why: 'w' }],
      }),
    ).toThrow('fx byDesign names no text case: media-submit');
    expect(() =>
      planCases(adapter, 'replay', { byDesign: [byDesign[1], byDesign[1]] as ByDesign }),
    ).toThrow('fx byDesign lists release twice');
  });

  it('selects text cases for a harness and media cases for a provider serving image', () => {
    expect(kindOf(fakeDeclaration({ id: 'h' }))).toBe('text');
    expect(kindOf({ serves: ['text', 'image'] })).toBe('media');
    expect(kindOf({ serves: ['text'] })).toBeUndefined();
    const media: ContractCase = { name: 'media-x', kind: 'media', run: () => Promise.resolve() };
    expect(
      planCases(adapter, 'replay', { byDesign: [], cases: [...cases, media] }).map(
        (p) => p.case.name,
      ),
    ).not.toContain('media-x');
  });
});

describe('runCase', () => {
  it('fails a replayed case with no recording, naming the missing file', async () => {
    const adapter = {
      ...fakeAdapter(fakeDeclaration({ id: 'fx' })),
      harness: () => ({ missing: 'tests/contract/recordings/fx/input-text.json' }),
    };
    await expect(
      runCase({
        adapter,
        mode: 'replay',
        planned: { name: 'fx input-text', action: 'run', case: caseNamed('input-text') },
        options: { byDesign: [] },
      }),
    ).rejects.toThrow('fx input-text: no recording, tests/contract/recordings/fx/input-text.json');
  });

  it('fails a planned trigger problem with its message, and passes a by-design entry', async () => {
    const adapter = fakeAdapter(fakeDeclaration({ id: 'fx' }));
    await expect(
      runCase({
        adapter,
        mode: 'live',
        planned: {
          name: 'n',
          action: 'fail',
          case: caseNamed('error-auth'),
          message: 'the message',
        },
        options: { byDesign: [] },
      }),
    ).rejects.toThrow('the message');
    const entry = { case: 'release', reason: 'does not arise', why: 'w' } as const;
    await expect(
      runCase({
        adapter,
        mode: 'replay',
        planned: { name: 'n', action: 'by-design', case: caseNamed('release'), entry },
        options: { byDesign: [entry] },
      }),
    ).resolves.toBeUndefined();
  });

  it('fails a refusal case the core does not refuse', async () => {
    const adapter = fakeAdapter(fakeDeclaration({ id: 'fx' }));
    await expect(
      runCase({
        adapter,
        mode: 'replay',
        planned: {
          name: 'n',
          action: 'refuse',
          case: caseNamed('output-valid'),
          needs: 'does not support structured output',
        },
        options: { byDesign: [] },
      }),
    ).rejects.toThrow('the core must refuse it');
  });

  it('live: a before trigger changes the spec and adds env to this session’s childEnv only', async () => {
    const declaration = fakeDeclaration({ id: 'fx' });
    const fake = new FakeHarness({
      declaration,
      attempts: [{ turns: [[{ type: 'error', kind: 'auth' }]] }],
    });
    const adapter = { ...fakeAdapter(declaration), harness: () => fake.factory };
    const triggers: Triggers = {
      'error-auth': {
        before: (spec) => ({
          spec: { ...spec, model: 'no-such-model' },
          env: { VENDOR_HOME: '/tmp/empty' },
        }),
      },
      'error-invalid': before,
      'error-transient': before,
    };
    await runCase({
      adapter,
      mode: 'live',
      planned: { name: 'fx error-auth', action: 'run', case: caseNamed('error-auth') },
      options: { byDesign: [], triggers },
    });
    const start = fake.callsOf('start')[0] as { spec: SessionSpec };
    expect(start.spec.model).toBe('no-such-model');
    expect(start.spec.childEnv).toEqual({ VENDOR_HOME: '/tmp/empty' });
  });

  /** One fresh and three retried attempts, each acknowledged, with first output, then cut off `transient` (D29 S5). */
  const cutOff = (): FakeAttempt => ({
    turns: [
      [
        { type: 'acknowledged' },
        { type: 'text', delta: 'a' },
        { type: 'error', kind: 'transient' },
      ],
    ],
  });
  const retried = () => {
    const declaration = fakeDeclaration({ id: 'fx' });
    const fake = new FakeHarness({
      declaration,
      attempts: [cutOff(), cutOff(), cutOff(), cutOff()],
    });
    return {
      fake,
      adapter: {
        ...fakeAdapter(declaration),
        harness: () => fake.factory,
        vendorPids: () => [4242],
      },
    };
  };
  const runTransient = (adapter: ReturnType<typeof retried>['adapter'], trigger: Trigger) =>
    runCase({
      adapter,
      mode: 'live',
      planned: { name: 'fx error-transient', action: 'run', case: caseNamed('error-transient') },
      options: { byDesign: [], triggers: { ...allTriggers, 'error-transient': trigger } },
    });

  it('live: before is called before every start, each with that start’s spec; one acting without resumeId changes the first only', async () => {
    const { fake, adapter } = retried();
    const specs: SessionSpec[] = [];
    await runTransient(adapter, {
      before: (spec) => {
        specs.push(spec);
        return spec.resumeId === undefined ? { spec: { ...spec, model: 'changed' } } : {};
      },
    });
    const starts = fake.callsOf('start');
    expect(specs).toHaveLength(4);
    expect(starts).toHaveLength(4);
    expect(specs[0]!.resumeId).toBeUndefined();
    expect(specs.slice(1).map((spec) => spec.resumeId)).toEqual(['fx-s0', 'fx-s0', 'fx-s0']);
    expect(starts.map((start) => start.spec.model)).toEqual([
      'changed',
      'fake-model',
      'fake-model',
      'fake-model',
    ]);
  });

  it('live: during is called at every attempt’s acknowledgement and first output, with at, spec and the one vendor pid', async () => {
    const { fake, adapter } = retried();
    const calls: { at: string; resumeId: string | undefined; pid: number }[] = [];
    await runTransient(adapter, {
      during: (ctx) =>
        void calls.push({ at: ctx.at, resumeId: ctx.spec.resumeId, pid: ctx.vendorPid() }),
    });
    const ids = [undefined, 'fx-s0', 'fx-s0', 'fx-s0'];
    expect(calls).toEqual(
      ids.flatMap((resumeId) => [
        { at: 'acknowledged', resumeId, pid: 4242 },
        { at: 'output', resumeId, pid: 4242 },
      ]),
    );
    expect(fake.callsOf('start').map((start) => start.spec.resumeId)).toEqual(ids);
  });

  it('live: an acknowledged event reaches the core after its during hook, so each retried attempt logs ok before its retry marker', async () => {
    const { adapter } = retried();
    const order: string[] = [];
    await runCase({
      adapter,
      mode: 'live',
      planned: { name: 'fx error-transient', action: 'run', case: caseNamed('error-transient') },
      options: {
        byDesign: [],
        triggers: {
          ...allTriggers,
          'error-transient': {
            during: (ctx) => {
              if (ctx.at === 'acknowledged') order.push('hook');
            },
          },
        },
      },
      onLogged: (event) => {
        if (event.type === 'model.attempted') order.push(`attempted:${event.outcome}`);
        if (event.type === 'turn.finished')
          order.push(event.retry === undefined ? 'finished' : `retry:${String(event.retry.n)}`);
      },
    });
    expect(order).toEqual([
      'hook',
      'attempted:ok',
      'retry:1',
      'hook',
      'attempted:ok',
      'retry:2',
      'hook',
      'attempted:ok',
      'retry:3',
      'hook',
      'attempted:ok',
      'finished',
    ]);
  });

  it('live: a during hook at the output the adapter reports, before any harness event shows it (D3)', async () => {
    const declaration = fakeDeclaration({ id: 'fx' });
    let report: () => void = () => undefined;
    const fake = new FakeHarness({
      declaration,
      attempts: [
        {
          turns: [
            [
              { type: 'acknowledged' },
              { type: 'builtinToolCall' },
              { type: 'text', delta: 'a' },
              { type: 'error', kind: 'transient' },
            ],
          ],
        },
        { turns: [answer('ok')] },
      ],
    });
    const seen: string[] = [];
    await runCase({
      adapter: {
        ...fakeAdapter(declaration),
        harness: () => fake.factory,
        vendorPids: () => [4242],
        watchOutput: (listener) => void (report = listener),
      },
      mode: 'live',
      planned: { name: 'fx retry-transient', action: 'run', case: caseNamed('retry-transient') },
      options: {
        byDesign: [],
        triggers: {
          ...allTriggers,
          'retry-transient': {
            during: (ctx) => {
              seen.push(ctx.at);
              // The vendor's built-in call, reported by the adapter on the first attempt only.
              if (ctx.at === 'acknowledged' && ctx.spec.resumeId === undefined) report();
            },
          },
        },
      },
      onLogged: (event) => {
        if (event.type === 'turn.started') seen.push('turn.started');
      },
    });
    // The first attempt's output is the adapter's report, and its later text is not a second one; the retry has no
    // report, so its first text is its output.
    expect(seen).toEqual([
      'acknowledged',
      'output',
      'turn.started',
      'acknowledged',
      'turn.started',
      'output',
    ]);
  });

  it('live: release fails without exactly one vendor pid, and passes once the pid is gone', async () => {
    const declaration = fakeDeclaration({ id: 'fx' });
    const adapter = (pids: number[]) => ({
      ...fakeAdapter(declaration),
      harness: () => new FakeHarness({ declaration, attempts: [oneShot('ok')] }).factory,
      vendorPids: () => pids,
    });
    const planned: Planned = { name: 'fx release', action: 'run', case: caseNamed('release') };
    await expect(
      runCase({ adapter: adapter([]), mode: 'live', planned, options: { byDesign: [] } }),
    ).rejects.toThrow('exactly one vendor pid');
    // A pid no process holds answers kill -0 with ESRCH: released at once.
    await expect(
      runCase({
        adapter: adapter([2 ** 22 + 7]),
        mode: 'live',
        planned,
        options: { byDesign: [] },
      }),
    ).resolves.toBeUndefined();
  });

  it('live with AGENT_RECORD=1 writes the case’s recording, scrubbed, and fails when the adapter recorded nothing', async () => {
    vi.stubEnv('AGENT_RECORD', '1');
    const recordings = join(scratch, 'recordings');
    const declaration = fakeDeclaration({ id: 'fx' });
    const adapter = {
      ...fakeAdapter(declaration),
      harness: () => new FakeHarness({ declaration, attempts: [oneShot('PONG')] }).factory,
      recorded: () => ({
        vendor: 'fake-cli',
        version: '0.0.1',
        recorded: { frames: [{ cwd: '/Users/me/x' }] },
      }),
    };
    const planned: Planned = {
      name: 'fx input-text',
      action: 'run',
      case: caseNamed('input-text'),
    };
    await runCase({
      adapter,
      mode: 'live',
      planned,
      options: { byDesign: [] },
      dirs: { recordings },
    });
    const written = JSON.parse(readFileSync(join(recordings, 'fx', 'input-text.json'), 'utf8')) as {
      frames: unknown[];
      source: string;
    };
    expect(written).toMatchObject({
      source: 'live',
      case: 'input-text',
      frames: [{ cwd: '<home>/x' }],
    });
    const silent = { ...adapter, recorded: () => undefined };
    await expect(
      runCase({
        adapter: silent,
        mode: 'live',
        planned,
        options: { byDesign: [] },
        dirs: { recordings },
      }),
    ).rejects.toThrow('fx input-text: the adapter recorded nothing');
    const keyed = fakeDeclaration({ id: 'fx', auth: ['apiKey'], textProtocols: ['openai-chat'] });
    const leaky = {
      ...fakeAdapter(keyed),
      harness: () => new FakeHarness({ declaration: keyed, attempts: [oneShot('PONG')] }).factory,
      auth: { provider: 'test', apiKey: 'live-key-string' },
      providers: [testProvider],
      recorded: () => ({ vendor: 'v', version: '1', recorded: { frames: ['live-key-string'] } }),
    };
    await expect(
      runCase({
        adapter: leaky,
        mode: 'live',
        planned,
        options: { byDesign: [] },
        dirs: { recordings },
      }),
    ).rejects.toThrow('recording not written: the live key string is in the recording');
  });

  it('live: an error whose case replays from a docs frame saves the real frame to captured/', async () => {
    const captured = join(scratch, 'captured');
    const declaration = fakeDeclaration({ id: 'fx' });
    const adapter = {
      ...fakeAdapter(declaration),
      harness: () =>
        new FakeHarness({
          declaration,
          attempts: [{ turns: [[{ type: 'error', kind: 'limit' }]] }],
        }).factory,
      errorFrame: () => ({ type: 'rate_limit_event', by: 'x@y.example' }),
    };
    const byDesign: ByDesign = [
      { case: 'error-limit-reset', reason: 'cannot be provoked', frame: 'f' },
      { case: 'error-refusal', reason: 'cannot be provoked', frame: 'f' },
      { case: 'release', reason: 'does not arise', why: 'w' },
    ];
    // The limit comes from the input-text case: any live case may meet it.
    await expect(
      runCase({
        adapter,
        mode: 'live',
        planned: { name: 'fx input-text', action: 'run', case: caseNamed('input-text') },
        options: { byDesign },
        dirs: { captured },
      }),
    ).rejects.toThrow();
    expect(
      JSON.parse(readFileSync(join(captured, 'fx', 'error-limit-reset.json'), 'utf8')),
    ).toEqual({ type: 'rate_limit_event', by: '<email>' });
    expect(existsSync(join(captured, 'fx', 'error-refusal.json'))).toBe(false);
    const noFrame = { ...adapter, errorFrame: () => undefined };
    await expect(
      runCase({
        adapter: noFrame,
        mode: 'live',
        planned: { name: 'fx error-limit', action: 'run', case: caseNamed('error-limit') },
        options: { byDesign },
        dirs: { captured: join(scratch, 'none') },
      }),
    ).resolves.toBeUndefined();
    expect(existsSync(join(scratch, 'none'))).toBe(false);
  });
});
