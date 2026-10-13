// Every request the real Pi sends for a conversation, through the adapter (tests/fake/pi-driven.ts): which requests
// a turn makes, when they are made, and what each carries.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fal } from '../../../agent/src/providers/fal/provider.js';
import { drive } from '../fake/pi-driven.js';
import { KEY } from '../fake/pi-mock.js';

const kinds = (requests: readonly { kind: string }[]) => requests.map((request) => request.kind);

describe('Pi’s compaction stays inside the turn', () => {
  it('a turn in Pi’s background band starts no compaction: no summary request is sent, by the turn’s end or after close()', async () => {
    // 85,000 is between the background threshold (78,848) and the blocking one (111,616) of a 128,000 window.
    const driven = await drive({ secondPromptTokens: 85_000 });
    expect(driven.sentAtThirdEnd).toEqual(['answer', 'answer', 'answer']);
    expect(driven.inFlightAtThirdEnd).toBe(0);
    expect(kinds(driven.requests)).toEqual(['answer', 'answer', 'answer']);
    expect(driven.turnEnds.map((end) => end.continues)).toEqual([false, false, false]);
  });

  it('a turn over the blocking threshold compacts first, inside the run: its end follows the summary call and carries its tokens', async () => {
    const driven = await drive({ secondPromptTokens: 120_000 });
    expect(driven.sentAtThirdEnd).toEqual(['answer', 'answer', 'summary', 'answer']);
    expect(driven.inFlightAtThirdEnd).toBe(0);
    expect(kinds(driven.requests)).toEqual(driven.sentAtThirdEnd);
    expect(driven.events.filter((event) => event.type === 'error')).toEqual([]);
    expect(driven.turnEnds.map((end) => [end.text, end.continues])).toEqual([
      ['ANSWER-1', false],
      ['ANSWER-2', false],
      ['ANSWER-4', false],
    ]);
    // The summary call and the answer, 10 in and 5 out each.
    expect(driven.turnEnds[2]!.usage).toEqual({ input: 20, cached: 0, output: 10 });
  });
});

describe('the headers of every request Pi sends', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('are the same, name for name and value for value, whatever the host’s OPENAI_CUSTOM_HEADERS, OPENAI_ORG_ID and OPENAI_PROJECT_ID', async () => {
    const plain = await drive({ overflow: true });
    vi.stubEnv(
      'OPENAI_CUSTOM_HEADERS',
      [
        'Accept: text/x-host-accept',
        'Authorization: Bearer host-token',
        'Content-Type: text/x-host',
        'x-session-id: host-session',
        'X-Host-Other: host-other',
      ].join('\n'),
    );
    vi.stubEnv('OPENAI_ORG_ID', 'org-host');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-host');
    const hosted = await drive({ overflow: true });
    expect(kinds(plain.requests)).toEqual(['answer', 'answer', 'overflow', 'summary', 'answer']);
    expect(kinds(hosted.requests)).toEqual(kinds(plain.requests));
    expect(hosted.requests.map((request) => request.headers)).toEqual(
      plain.requests.map((request) => request.headers),
    );
    // A generation request carries the conversation's own session id; a summary call carries none.
    const summary = {
      accept: 'application/json',
      authorization: `Key ${KEY}`,
      'content-type': 'application/json',
      'x-app-fal-disable-fallback': '1',
    };
    const generation = { ...summary, 'x-session-id': '<own>' };
    expect(plain.requests.map((request) => request.headers)).toEqual([
      generation,
      generation,
      generation,
      summary,
      generation,
    ]);
  });
});

describe('the conversation’s own session id in the host’s OPENAI_CUSTOM_HEADERS', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('adds nothing to a summary call, which Pi sends without one: every request equals the same run’s with the variable unset', async () => {
    const plain = await drive({ overflow: true });
    let named = 0;
    const hosted = await drive({
      overflow: true,
      // The id is stored with the conversation, so a host's static value can equal it on a continued run.
      onSessionId: (id) => {
        named += 1;
        vi.stubEnv('OPENAI_CUSTOM_HEADERS', `x-session-id: ${id}`);
      },
    });
    expect(named).toBe(1);
    expect(kinds(hosted.requests)).toEqual(['answer', 'answer', 'overflow', 'summary', 'answer']);
    expect(hosted.requests.map((request) => [request.kind, request.headers])).toEqual(
      plain.requests.map((request) => [request.kind, request.headers]),
    );
    expect(hosted.requests[3]!.headers['x-session-id']).toBeUndefined();
  });
});

describe('a session’s output format on the requests Pi sends', () => {
  const output = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
  const format = {
    type: 'json_schema',
    json_schema: { name: 'output', schema: output, strict: true },
  };
  const formats = (
    requests: readonly { kind: string; body: Readonly<Record<string, unknown>> }[],
  ) => requests.map((request) => [request.kind, request.body['response_format']]);

  it('a threshold compaction’s summary call carries no response_format; every generation request keeps it', async () => {
    const driven = await drive({ spec: { output }, secondPromptTokens: 120_000 });
    expect(formats(driven.requests)).toEqual([
      ['answer', format],
      ['answer', format],
      ['summary', undefined],
      ['answer', format],
    ]);
  });

  it('an overflow compaction’s summary call carries no response_format; every generation request keeps it', async () => {
    const driven = await drive({ spec: { output }, overflow: true });
    expect(formats(driven.requests)).toEqual([
      ['answer', format],
      ['answer', format],
      ['overflow', format],
      ['summary', undefined],
      ['answer', format],
    ]);
  });

  it('a session without output sends no response_format on any request, a summary call included', async () => {
    const driven = await drive({ overflow: true });
    expect(formats(driven.requests)).toEqual([
      ['answer', undefined],
      ['answer', undefined],
      ['overflow', undefined],
      ['summary', undefined],
      ['answer', undefined],
    ]);
  });

  it.each([
    ['fal’s endpoint', fal.text, KEY],
    [
      'a custom endpoint',
      { ...fal.text, baseUrl: 'https://example.test:8443/v9', authScheme: 'Bearer' },
      'another-key',
    ],
  ])(
    'the summary call goes to the model the endpoint knows, at %s, with the passed key, as every generation request does',
    async (_name, endpoint, apiKey) => {
      const access = { kind: 'apiKey', provider: 'fal', apiKey, endpoint } as const;
      const driven = await drive({ spec: { output, access }, overflow: true });
      expect(kinds(driven.requests)).toEqual(['answer', 'answer', 'overflow', 'summary', 'answer']);
      expect(
        driven.requests.map((request) => [
          request.url,
          request.body.model,
          request.headers['authorization'],
        ]),
      ).toEqual(
        driven.requests.map(() => [
          `${endpoint.baseUrl}/chat/completions`,
          'mock/unlisted-model',
          `${endpoint.authScheme} ${apiKey}`,
        ]),
      );
    },
  );
});
