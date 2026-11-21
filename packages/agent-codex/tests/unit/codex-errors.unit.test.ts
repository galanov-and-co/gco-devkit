// Codex's model check, error kinds and limits (phase-4-codex.md step 9; D6, D15, D19), on the real `model/list`
// answer (`tests/fixtures/probe/codex-model-list.json`, one page, hidden models included), edited to stage each case.
import { describe, expect, it } from 'vitest';

import type { HarnessEvent, SessionSpec } from '../../../agent/src/contracts.js';
import type { AgentError } from '../../../agent/src/errors.js';
import { errorInfoKind, isUsageLimit, latestReset, turnError } from '../../src/errors.js';
import { RpcFailure } from '../../src/transport.js';
import { flush, HAPPY, HANG, MODEL_LIST, THREAD } from '../fake/codex-server.js';
import { codexSpec, completed, onThread, startCodex } from '../fake/codex-session.js';

const errorsOf = (events: HarnessEvent[]): AgentError[] =>
  events.flatMap((event) => (event.type === 'error' ? [event.error] : []));

/** Starts a session on this `model/list` answer and lets it run to its first turn or its failure. */
async function check(spec: Partial<SessionSpec>, modelList: unknown = MODEL_LIST) {
  const started = startCodex(codexSpec(spec), 'hi', {
    script: { ...HAPPY, 'model/list': modelList },
  });
  await flush(6);
  return { ...started, methods: started.server().methods() };
}

describe('the model check (D15)', () => {
  it('accepts a listed model and effort, then sends thread/start', async () => {
    const { methods, events } = await check({ model: 'gpt-5.6-luna', effort: 'low' });
    expect(methods).toEqual([
      'initialize',
      'initialized',
      'account/read',
      'model/list',
      'config/read',
      'thread/start',
      'turn/start',
    ]);
    expect(errorsOf(events)).toEqual([]);
  });

  it('reads model/list with hidden models included', async () => {
    const { server } = await check({});
    expect(server().paramsOf('model/list')).toEqual([{ includeHidden: true }]);
  });

  it('fails invalid on an id model/list does not list, sending no thread/start', async () => {
    const { methods, events } = await check({ model: 'gpt-nonexistent' });
    expect(errorsOf(events).map((e) => e.kind)).toEqual(['invalid']);
    expect(methods).not.toContain('thread/start');
    expect(methods).not.toContain('turn/start');
  });

  it('fails invalid on an effort the model does not support, sending no thread/start', async () => {
    const { methods, events } = await check({ model: 'gpt-5.5', effort: 'max' });
    expect(errorsOf(events).map((e) => e.kind)).toEqual(['invalid']);
    expect(errorsOf(events)[0]!.message).toContain('max');
    expect(methods).not.toContain('thread/start');
  });

  it('accepts an id on page 2, following nextCursor', async () => {
    const at = MODEL_LIST.data.findIndex((model) => model.model === 'gpt-5.6-luna');
    const pages: Record<string, unknown> = {
      first: { data: MODEL_LIST.data.slice(0, at), nextCursor: 'page-2' },
      'page-2': { data: MODEL_LIST.data.slice(at), nextCursor: null },
    };
    const { methods, events, server } = await check(
      { model: 'gpt-5.6-luna' },
      (params: unknown) => {
        const cursor = (params as { cursor?: string }).cursor;
        return pages[cursor ?? 'first'];
      },
    );
    expect(server().paramsOf('model/list')).toEqual([
      { includeHidden: true },
      { includeHidden: true, cursor: 'page-2' },
    ]);
    expect(methods).toContain('thread/start');
    expect(errorsOf(events)).toEqual([]);
  });

  it('accepts a hidden model', async () => {
    expect(MODEL_LIST.data.find((model) => model.model === 'gpt-reserve')?.hidden).toBe(true);
    const { methods, events } = await check({ model: 'gpt-reserve' });
    expect(methods).toContain('thread/start');
    expect(errorsOf(events)).toEqual([]);
  });

  it('matches the id against Model.model, not Model.id', async () => {
    const edited = {
      ...MODEL_LIST,
      data: MODEL_LIST.data.map((model) =>
        model.model === 'gpt-5.6-luna' ? { ...model, id: 'luna-alias' } : model,
      ),
    };
    const byModel = await check({ model: 'gpt-5.6-luna' }, edited);
    expect(byModel.methods).toContain('thread/start');
    const byId = await check({ model: 'luna-alias' }, edited);
    expect(errorsOf(byId.events).map((e) => e.kind)).toEqual(['invalid']);
    expect(byId.methods).not.toContain('thread/start');
  });

  it('gives transient on an error answer to model/list, sending no thread/start', async () => {
    const { methods, events } = await check({}, new RpcFailure(-32603, 'model list failed'));
    expect(errorsOf(events).map((e) => e.kind)).toEqual(['transient']);
    expect(methods).not.toContain('thread/start');
  });

  it('a guard refusal sends no model/list, thread/start or thread/resume', async () => {
    for (const resumeId of [undefined, THREAD]) {
      const started = startCodex(codexSpec(resumeId ? { resumeId } : {}), 'hi', {
        script: {
          ...HAPPY,
          'account/read': { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
        },
      });
      await flush(6);
      expect(errorsOf(started.events).map((e) => e.kind)).toEqual(['auth']);
      expect(started.server().methods()).toEqual(['initialize', 'initialized', 'account/read']);
    }
  });

  it('a missing login fails auth too', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: {
        ...HAPPY,
        'account/read': { account: null, requiresOpenaiAuth: true },
      },
    });
    await flush(6);
    expect(errorsOf(started.events).map((e) => e.kind)).toEqual(['auth']);
    expect(started.server().methods()).not.toContain('model/list');
  });
});

describe('D15’s Codex table', () => {
  it.each([
    ['unauthorized', 'auth'],
    ['usageLimitExceeded', 'limit'],
    ['rateLimitExceeded', 'limit'],
    ['serverOverloaded', 'transient'],
    ['internalServerError', 'transient'],
    ['cyberPolicy', 'refusal'],
    ['misalignmentPolicyViolation', 'refusal'],
    ['badRequest', 'invalid'],
    ['modelNotFound', 'invalid'],
    ['flexUnavailable', 'transient'],
    ['policyCapacityUnavailable', 'transient'],
    ['inferenceHookDenied', 'unknown'],
    ['tooManyDenials', 'unknown'],
    ['other', 'unknown'],
    ['contextWindowExceeded', 'unknown'],
    ['sandboxError', 'unknown'],
    [null, 'unknown'],
    [undefined, 'unknown'],
  ] as const)('%s → %s', (info, kind) => {
    expect(errorInfoKind(info as never)).toBe(kind);
  });

  const variants = [
    'httpConnectionFailed',
    'responseStreamConnectionFailed',
    'responseStreamDisconnected',
    'responseTooManyFailedAttempts',
  ];
  const statuses = [
    [401, 'auth'],
    [403, 'auth'],
    [404, 'invalid'],
    [422, 'invalid'],
    [429, 'limit'],
    [null, 'transient'],
    [500, 'transient'],
    [503, 'transient'],
    [409, 'unknown'],
  ] as const;
  it.each(variants.flatMap((variant) => statuses.map(([status, kind]) => [variant, status, kind])))(
    '%s with httpStatusCode %s → %s',
    (variant, status, kind) => {
      expect(errorInfoKind({ [variant as string]: { httpStatusCode: status } })).toBe(kind);
    },
  );

  it('an object variant that carries no status is unknown', () => {
    expect(errorInfoKind({ activeTurnNotSteerable: { turnKind: 'review' } })).toBe('unknown');
  });

  it('a failed turn with no error is unknown, with a message of its own', () => {
    const error = turnError(null);
    expect(error.kind).toBe('unknown');
    expect(error.message).toBe('the Codex turn failed');
  });

  it('a failed turn’s error carries the vendor message and the kind', () => {
    const error = turnError({
      message: 'policy',
      codexErrorInfo: 'cyberPolicy',
      additionalDetails: null,
      misalignment: null,
    });
    expect(error.kind).toBe('refusal');
    expect(error.message).toBe('policy');
    expect(error.resetsAt).toBeUndefined();
    expect(error.retryAfterMs).toBeUndefined();
  });

  // The vendor's refusal of an output schema whose objects lack `additionalProperties: false`, as 0.157.1 and the
  // pinned 0.169.0 send it (D29 Phase 4 execution; live L22, 2026-11-21): `codexErrorInfo` `other`, the upstream
  // body as the message.
  const VENDOR =
    "Invalid schema for response_format 'codex_output_schema': In context=(), 'additionalProperties' is required to be supplied and to be false.";
  const body = (code: string, status = 400): string =>
    JSON.stringify(
      {
        type: 'error',
        error: {
          type: 'invalid_request_error',
          code,
          message: VENDOR,
          param: 'text.format.schema',
        },
        status,
      },
      null,
      2,
    );
  const failed = (message: string, codexErrorInfo: 'other' | null = 'other') => ({
    message,
    codexErrorInfo,
    additionalDetails: null,
    misalignment: null,
  });

  it('a 400 invalid_json_schema under other is invalid, naming the vendor’s message', () => {
    const error = turnError(failed(body('invalid_json_schema')));
    expect(error.kind).toBe('invalid');
    expect(error.message).toBe(VENDOR);
  });

  it('the same body with no vendor message is invalid with the message as sent', () => {
    const message = JSON.stringify({ error: { code: 'invalid_json_schema' }, status: 400 });
    const error = turnError(failed(message));
    expect(error.kind).toBe('invalid');
    expect(error.message).toBe(message);
  });

  it.each([
    ['another code', failed(body('invalid_value'))],
    ['another status', failed(body('invalid_json_schema', 500))],
    ['a message that is not JSON', failed('invalid_json_schema')],
    ['JSON that is not an object', failed('"invalid_json_schema"')],
    ['JSON null', failed('null')],
    ['a null codexErrorInfo', failed(body('invalid_json_schema'), null)],
  ])('%s under other stays unknown with the message as sent', (_case, error) => {
    const mapped = turnError(error);
    expect(mapped.kind).toBe('unknown');
    expect(mapped.message).toBe(error.message);
  });

  it('only usageLimitExceeded reads the rate limits', () => {
    expect(
      isUsageLimit({
        message: '',
        codexErrorInfo: 'usageLimitExceeded',
        additionalDetails: null,
        misalignment: null,
      }),
    ).toBe(true);
    expect(
      isUsageLimit({
        message: '',
        codexErrorInfo: 'rateLimitExceeded',
        additionalDetails: null,
        misalignment: null,
      }),
    ).toBe(false);
    expect(isUsageLimit(null)).toBe(false);
  });
});

const window = (usedPercent: number, resetsAt: number | null) => ({
  usedPercent,
  windowDurationMins: 300,
  resetsAt,
});
const snapshot = (primary: unknown, secondary: unknown = null) => ({
  limitId: null,
  limitName: null,
  primary,
  secondary,
  credits: null,
  planType: null,
  rateLimitReachedType: null,
});

describe('limits via account/rateLimits/read (D19)', () => {
  const T1 = 1_791_000_000;
  const T2 = 1_791_100_000;

  it('takes the later resetsAt of two windows at 100%, one in rateLimits, one by limit id', () => {
    expect(
      latestReset({
        rateLimits: snapshot(window(100, T1), window(40, T2 + 999)) as never,
        rateLimitsByLimitId: { codex: snapshot(null, window(100, T2)) as never },
      }),
    ).toBe(new Date(T2 * 1000).toISOString());
  });

  it('skips a window at 100% with no resetsAt, and keeps the later of two in one snapshot', () => {
    expect(
      latestReset({
        rateLimits: snapshot(window(100, T2), window(100, T1)) as never,
        rateLimitsByLimitId: { a: snapshot(window(100, null)) as never, b: null as never },
      }),
    ).toBe(new Date(T2 * 1000).toISOString());
  });

  it('gives no reset time when the only window at 100% has no resetsAt', () => {
    expect(
      latestReset({ rateLimits: snapshot(window(100, null)) as never, rateLimitsByLimitId: null }),
    ).toBeUndefined();
  });

  it('gives no reset time when no window is at 100%', () => {
    expect(
      latestReset({
        rateLimits: snapshot(window(99.9, T1), window(10, T2)) as never,
        rateLimitsByLimitId: null,
      }),
    ).toBeUndefined();
    expect(latestReset(undefined)).toBeUndefined();
  });

  it('a usageLimitExceeded turn ends limit with that reset time', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: {
        ...HAPPY,
        'account/rateLimits/read': {
          rateLimits: snapshot(window(100, T1)),
          rateLimitsByLimitId: null,
        },
      },
    });
    await flush(5);
    started.server().emit(
      'turn/completed',
      completed('failed', {
        message: 'You have hit your usage limit.',
        codexErrorInfo: 'usageLimitExceeded',
        additionalDetails: null,
        misalignment: null,
      }),
    );
    await flush(5);
    const [error] = errorsOf(started.events);
    expect(error?.kind).toBe('limit');
    expect(error?.resetsAt).toBe(new Date(T1 * 1000).toISOString());
    expect(started.server().methods()).toContain('account/rateLimits/read');
  });

  it('a limit with an unreadable reset gives limit with no reset time', async () => {
    const started = startCodex(codexSpec(), 'hi', {
      script: {
        ...HAPPY,
        'account/rateLimits/read': new RpcFailure(-32603, 'no'),
      },
    });
    await flush(5);
    started.server().emit(
      'turn/completed',
      completed('failed', {
        message: 'x',
        codexErrorInfo: 'usageLimitExceeded',
        additionalDetails: null,
        misalignment: null,
      }),
    );
    await flush(5);
    const [error] = errorsOf(started.events);
    expect(error?.kind).toBe('limit');
    expect(error?.resetsAt).toBeUndefined();
  });
});

describe('turn failures and exits (D6)', () => {
  it('a failed turn gives the error; a turn the vendor retried and then completed gives none', async () => {
    const failed = startCodex();
    await flush(5);
    failed.server().emit(
      'turn/completed',
      completed('failed', {
        message: 'bad',
        codexErrorInfo: 'badRequest',
        additionalDetails: null,
        misalignment: null,
      }),
    );
    await flush(3);
    expect(errorsOf(failed.events).map((e) => e.kind)).toEqual(['invalid']);
    expect(failed.server().methods()).not.toContain('account/rateLimits/read');

    const retried = startCodex();
    await flush(5);
    retried.server().emit(
      'error',
      onThread({
        error: {
          message: 'reconnecting',
          codexErrorInfo: 'serverOverloaded',
          additionalDetails: null,
          misalignment: null,
        },
        willRetry: true,
      }),
    );
    retried.server().emit('turn/completed', completed('completed'));
    await flush(3);
    expect(errorsOf(retried.events)).toEqual([]);
    expect(retried.events.map((e) => e.type)).toEqual(['acknowledged', 'turnEnd']);
  });

  it('an app-server exit during an active turn gives transient', async () => {
    const started = startCodex();
    await flush(5);
    started.server().exit(null, 'SIGKILL');
    await flush(3);
    expect(errorsOf(started.events).map((e) => e.kind)).toEqual(['transient']);
    expect(errorsOf(started.events)[0]!.message).toContain('SIGKILL');
    expect(started.done()).toBe(true);
  });

  it('the same exit after the adapter’s own kill() gives the same transient', async () => {
    const started = startCodex();
    await flush(5);
    started.session.kill();
    await flush(3);
    expect(started.server().killed).toBe(true);
    expect(errorsOf(started.events).map((e) => e.kind)).toEqual(['transient']);
  });

  it('an exit outside a turn gives transient', async () => {
    const started = startCodex(codexSpec(), 'hi', { script: { ...HAPPY, 'config/read': HANG } });
    await flush(5);
    started.server().exit(1, null);
    await flush(3);
    expect(errorsOf(started.events).map((e) => e.kind)).toEqual(['transient']);
  });
});
