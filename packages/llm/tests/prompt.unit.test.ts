import { describe, expect, it, vi } from 'vitest';

import type { PromptArgs, TurnEvent } from '../src/types.js';

const claudeRun = vi.fn();
const codexRun = vi.fn();

vi.mock('../src/backends/index.js', () => ({
  claude: {
    run: (...args: unknown[]): AsyncGenerator<TurnEvent> =>
      claudeRun(...args) as AsyncGenerator<TurnEvent>,
  },
  codex: {
    run: (...args: unknown[]): AsyncGenerator<TurnEvent> =>
      codexRun(...args) as AsyncGenerator<TurnEvent>,
  },
}));

function* eventsOf(...events: TurnEvent[]): Generator<TurnEvent> {
  for (const event of events) yield event;
}

function baseArgs(overrides: Partial<PromptArgs> = {}): PromptArgs {
  return {
    provider: 'claude',
    model: 'opus',
    effort: 'low',
    input: 'hello',
    ...overrides,
  };
}

describe('prompt()', () => {
  it('dispatches to the claude backend for provider: claude', async () => {
    claudeRun.mockReturnValue(eventsOf({ kind: 'text', text: 'hi' }));
    const { prompt } = await import('../src/prompt.js');

    const events: TurnEvent[] = [];
    for await (const event of prompt(baseArgs({ provider: 'claude' }))) events.push(event);

    expect(events).toEqual([{ kind: 'text', text: 'hi' }]);
    expect(claudeRun).toHaveBeenCalledOnce();
    expect(codexRun).not.toHaveBeenCalled();
  });

  it('dispatches to the codex backend for provider: codex', async () => {
    claudeRun.mockClear();
    codexRun.mockClear();
    codexRun.mockReturnValue(eventsOf({ kind: 'text', text: 'yo' }));
    const { prompt } = await import('../src/prompt.js');

    const events: TurnEvent[] = [];
    for await (const event of prompt(baseArgs({ provider: 'codex' }))) events.push(event);

    expect(events).toEqual([{ kind: 'text', text: 'yo' }]);
    expect(codexRun).toHaveBeenCalledOnce();
    expect(claudeRun).not.toHaveBeenCalled();
  });

  it.each(['claude', 'codex'] as const)(
    'emits a terminal error when the %s harness throws before reporting a turn',
    async (provider) => {
      const cause = Object.assign(new Error(`spawn ${provider} ENOENT`), { code: 'ENOENT' });
      async function* failed(): AsyncGenerator<TurnEvent> {
        await Promise.resolve();
        throw cause;
      }
      (provider === 'claude' ? claudeRun : codexRun).mockReturnValueOnce(failed());
      const { prompt } = await import('../src/prompt.js');

      const events: TurnEvent[] = [];
      for await (const event of prompt(baseArgs({ provider }))) events.push(event);

      expect(events).toEqual([{ kind: 'error', classified: { kind: 'fatal', cause } }]);
    },
  );

  it('rejects resumeId together with tooling.builtin: false before any backend runs', async () => {
    claudeRun.mockClear();
    codexRun.mockClear();
    const { prompt } = await import('../src/prompt.js');

    const stream = prompt(baseArgs({ resumeId: 'sess-1', tooling: { builtin: false } }));
    await expect(stream.next()).rejects.toThrow(
      /resumeId is rejected together with tooling.builtin: false/,
    );
    expect(claudeRun).not.toHaveBeenCalled();
    expect(codexRun).not.toHaveBeenCalled();
  });

  it('allows resumeId when tooling.builtin is true (the default)', async () => {
    claudeRun.mockClear();
    codexRun.mockClear();
    claudeRun.mockReturnValue(eventsOf({ kind: 'init', vendorSessionId: 'x' }));
    const { prompt } = await import('../src/prompt.js');

    const events: TurnEvent[] = [];
    for await (const event of prompt(baseArgs({ resumeId: 'sess-1' }))) events.push(event);

    expect(events).toEqual([{ kind: 'init', vendorSessionId: 'x' }]);
  });

  it('allows resumeId when tooling is entirely absent', async () => {
    claudeRun.mockClear();
    codexRun.mockClear();
    claudeRun.mockReturnValue(eventsOf({ kind: 'init', vendorSessionId: 'x' }));
    const { prompt } = await import('../src/prompt.js');

    const events: TurnEvent[] = [];
    for await (const event of prompt(baseArgs({ resumeId: 'sess-1' }))) events.push(event);

    expect(events).toEqual([{ kind: 'init', vendorSessionId: 'x' }]);
  });

  it('refuses an unknown provider', async () => {
    const { prompt } = await import('../src/prompt.js');
    const stream = prompt({ ...baseArgs(), provider: 'nope' as unknown as 'claude' });
    await expect(stream.next()).rejects.toThrow(/unknown provider/);
  });
});
