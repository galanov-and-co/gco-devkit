import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  lookAtMessages,
  sendAllAgain,
  showFailedQueues,
  type FailedQueueSettings,
} from '../src/index.js';
import { ACCOUNT_ID, FakeCloudflare, TOKEN } from './fake-cloudflare.js';

const SETTINGS: FailedQueueSettings = {
  accountId: ACCOUNT_ID,
  token: TOKEN,
  prefixes: ['sameauth', 'gco-mail'],
  environment: 'prod',
};
const FAILED = 'gco-mail-failed-prod';
const NORMAL = 'gco-mail-prod';

let cloudflare: FakeCloudflare;

beforeEach(() => {
  cloudflare = new FakeCloudflare();
  vi.stubGlobal('fetch', cloudflare.fetch);
  vi.spyOn(Date, 'now').mockImplementation(() => cloudflare.now);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** `count` messages in the failed queue, and an empty normal one. */
function failed(count: number): unknown[] {
  const bodies = Array.from({ length: count }, (_, n) => ({ n, text: `Grüße ${n} 👋` }));
  cloudflare.queues.set(NORMAL, []);
  cloudflare.queues.set(FAILED, []);
  cloudflare.add(FAILED, ...bodies);
  return bodies;
}

const writes = () =>
  cloudflare.requests.filter(({ method, path }) => {
    return method === 'POST' && !path.endsWith('/peek');
  });

describe('showFailedQueues', () => {
  it('finds each failed queue of the environment by its first words, and no other', async () => {
    cloudflare.add('gco-mail-failed-prod', { n: 1 }, { n: 2 });
    const oldest = cloudflare.now - 1;
    cloudflare.queues.set('sameauth-edge-copies-failed-prod', []);
    for (const other of [
      'gco-mail-prod',
      'gco-mail-failed-stg',
      'gco-mail-failed-eu-prod',
      'gco-mail-failed',
      'gco-mailer-failed-prod',
      'my-gco-mail-failed-prod',
      'freerun-failed-prod',
    ]) {
      cloudflare.add(other, { n: 3 });
    }

    expect(await showFailedQueues(SETTINGS)).toEqual([
      { name: 'gco-mail-failed-prod', count: 2, oldestAt: oldest },
      { name: 'sameauth-edge-copies-failed-prod', count: 0, oldestAt: null },
    ]);
    expect(writes()).toEqual([]);
  });

  it('finds one behind hundreds of other queues', async () => {
    for (let n = 0; n < 250; n++) cloudflare.queues.set(`other-${n}`, []);
    failed(1);
    expect(await showFailedQueues(SETTINGS)).toMatchObject([{ name: FAILED, count: 1 }]);
  });
});

describe('lookAtMessages', () => {
  it('returns whole messages and takes none out', async () => {
    const [first] = failed(1);
    cloudflare.add(FAILED, 'plain text');
    const before = structuredClone(cloudflare.queues);

    const look = await lookAtMessages(SETTINGS, FAILED);
    expect(look).toEqual({
      messages: [
        { id: 'm1', writtenAt: expect.any(Number) as number, tries: 0, body: first },
        { id: 'm2', writtenAt: expect.any(Number) as number, tries: 0, body: 'plain text' },
      ],
      more: false,
    });
    expect(writes()).toEqual([]);
    // Not a try used up either.
    expect(cloudflare.queues).toEqual(before);
  });

  it('says when there may be more than it returned', async () => {
    failed(101);
    const look = await lookAtMessages(SETTINGS, FAILED);
    expect(look.messages).toHaveLength(100);
    expect(look.more).toBe(true);

    failed(3);
    cloudflare.count = 4;
    expect((await lookAtMessages(SETTINGS, FAILED)).more).toBe(true);
  });

  it('returns a body it can’t read as Cloudflare gave it', async () => {
    failed(0);
    cloudflare.write(FAILED, 'v8', 'x');
    const { messages } = await lookAtMessages(SETTINGS, FAILED);
    expect(messages).toMatchObject([{ body: Buffer.from('"x"').toString('base64') }]);
  });
});

describe('sendAllAgain', () => {
  it('moves every message, unchanged, to the queue of the same name without `-failed`', async () => {
    const bodies = failed(250);
    cloudflare.add(FAILED, 'plain text');

    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 251, left: 0, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual([...bodies, 'plain text']);
    const types = cloudflare.queues.get(NORMAL)?.map(({ type }) => type);
    expect(types).toEqual([...bodies.map(() => 'json'), 'text']);
    expect(cloudflare.bodies(FAILED)).toEqual([]);
  });

  it('reads a JSON body that Cloudflare didn’t encode', async () => {
    failed(0);
    const { fetch } = cloudflare;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await fetch(url, init);
      if (!url.endsWith('/pull')) return response;
      const text = await response.text();
      const encoded = Buffer.from('{"n":1}').toString('base64');
      return new Response(text.replace(encoded, String.raw`{\"n\":1}`));
    });
    cloudflare.add(FAILED, { n: 1 });

    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 1, left: 0, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual([{ n: 1 }]);
  });

  it('moves a message that Cloudflare doesn’t count', async () => {
    const bodies = failed(1);
    cloudflare.count = 0;
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 1, left: 0, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual(bodies);
  });

  it('sends each message once and ends, though each fails again at once', async () => {
    const bodies = failed(150);
    cloudflare.meanwhile = ({ path, body }) => {
      if (!path.endsWith('/batch')) return;
      cloudflare.add(FAILED, ...(body['messages'] as { body: unknown }[]).map((sent) => sent.body));
    };
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 150, left: 150, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual(bodies);
  });

  it('ends though a new message arrives before each pull', async () => {
    failed(3);
    cloudflare.count = 0;
    cloudflare.meanwhile = ({ path }) => {
      if (path.endsWith('/pull')) cloudflare.add(FAILED, 'new');
    };
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 3, left: 2, skipped: 0 });
  });

  it('ends after four minutes, before a message it skipped comes back', async () => {
    failed(0);
    cloudflare.write(FAILED, 'v8', 'x');
    cloudflare.add(FAILED, ...Array.from({ length: 500 }, (_, n) => ({ n })));
    cloudflare.meanwhile = ({ path }) => {
      if (path.endsWith('/pull')) cloudflare.now += 80_000;
    };
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 299, left: 202, skipped: 1 });
  });

  it('stops after a given number, says how many are left, and the next call moves them', async () => {
    const bodies = failed(130);
    expect(await sendAllAgain(SETTINGS, FAILED, 110)).toEqual({ sent: 110, left: 20, skipped: 0 });
    expect(await sendAllAgain(SETTINGS, FAILED, 110)).toEqual({ sent: 20, left: 0, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual(bodies);
  });

  it('counts a message it skips towards the given number', async () => {
    failed(0);
    cloudflare.write(FAILED, 'v8', 'x');
    cloudflare.add(FAILED, { n: 1 }, { n: 2 });
    expect(await sendAllAgain(SETTINGS, FAILED, 2)).toEqual({ sent: 1, left: 2, skipped: 1 });
  });

  it('says how many are left, though Cloudflare still counts what it sent', async () => {
    failed(212);
    cloudflare.count = 212;
    expect(await sendAllAgain(SETTINGS, FAILED, 100)).toEqual({ sent: 100, left: 112, skipped: 0 });
  });

  it('ends when nothing more comes, though Cloudflare counted more', async () => {
    failed(3);
    cloudflare.count = 5;
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 3, left: 2, skipped: 0 });
  });

  it('counts what a stopped run still holds as left', async () => {
    failed(250);
    cloudflare.fault = { at: 4, kind: 'lost' };
    await expect(sendAllAgain(SETTINGS, FAILED)).rejects.toThrow('write to');
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 150, left: 100, skipped: 0 });
  });

  it('writes large messages in as many parts as Cloudflare takes', async () => {
    failed(0);
    const large = Array.from({ length: 5 }, (_, n) => ({ n, text: 'é'.repeat(59_000) }));
    cloudflare.add(FAILED, ...large);
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 5, left: 0, skipped: 0 });
    expect(cloudflare.bodies(NORMAL)).toEqual(large);
  });

  it.each(['lost', 'unanswered'] as const)(
    'stopped at any point by a request that is %s, it has lost nothing, and the next call finishes',
    async (kind) => {
      failed(150);
      await sendAllAgain(SETTINGS, FAILED);
      const requests = cloudflare.requests.length;

      for (let at = 1; at <= requests; at++) {
        cloudflare = new FakeCloudflare();
        vi.stubGlobal('fetch', cloudflare.fetch);
        const all = new Set(failed(150).map((body) => JSON.stringify(body)));
        const held = () =>
          new Set(
            [NORMAL, FAILED].flatMap((name) =>
              cloudflare.bodies(name).map((body) => JSON.stringify(body)),
            ),
          );

        cloudflare.fault = { at, kind };
        await expect(sendAllAgain(SETTINGS, FAILED)).rejects.toThrow();
        expect(held()).toEqual(all);

        // Once what it had pulled is free again.
        cloudflare.now += 3_600_000;
        await sendAllAgain(SETTINGS, FAILED);
        expect(cloudflare.bodies(FAILED)).toEqual([]);
        expect(held()).toEqual(all);
      }
    },
  );

  it('loses and doubles nothing when two people start it at once', async () => {
    const bodies = failed(150);
    const answers = await Promise.all([
      sendAllAgain(SETTINGS, FAILED),
      sendAllAgain(SETTINGS, FAILED),
    ]);
    expect(answers.reduce((sum, { sent }) => sum + sent, 0)).toBe(150);
    expect(cloudflare.bodies(NORMAL)).toHaveLength(150);
    expect(cloudflare.bodies(NORMAL)).toEqual(expect.arrayContaining(bodies));
  });

  it('moves nothing when the normal queue doesn’t exist', async () => {
    failed(1);
    cloudflare.queues.delete(NORMAL);
    await expect(sendAllAgain(SETTINGS, FAILED)).rejects.toThrow(`no queue ${NORMAL}`);
    expect(writes()).toEqual([]);
  });

  it('leaves a message it can’t write back unchanged, and moves the others', async () => {
    const bodies = failed(120);
    cloudflare.write(FAILED, 'v8', 'x');
    expect(await sendAllAgain(SETTINGS, FAILED)).toEqual({ sent: 120, left: 1, skipped: 1 });
    expect(cloudflare.bodies(NORMAL)).toEqual(bodies);
    expect(cloudflare.bodies(FAILED)).toHaveLength(1);
  });

  it.each([0, -1, 2.5, NaN])('refuses a limit of %s before it asks Cloudflare', async (limit) => {
    failed(3);
    await expect(sendAllAgain(SETTINGS, FAILED, limit)).rejects.toThrow('whole number');
    expect(cloudflare.requests).toEqual([]);
  });
});

describe('every action on one queue', () => {
  it.each([
    'gco-mail-prod',
    'gco-mail-failed-stg',
    'gco-mailer-failed-prod',
    'freerun-failed-prod',
    '',
  ])('refuses "%s" before it asks Cloudflare', async (name) => {
    cloudflare.add(name, { n: 1 });
    await expect(lookAtMessages(SETTINGS, name)).rejects.toThrow('failed queue');
    await expect(sendAllAgain(SETTINGS, name)).rejects.toThrow('failed queue');
    expect(cloudflare.requests).toEqual([]);
  });

  it.each([
    ['showFailedQueues', 2, () => showFailedQueues(SETTINGS)],
    ['lookAtMessages', 3, () => lookAtMessages(SETTINGS, FAILED)],
    ['sendAllAgain', 6, () => sendAllAgain(SETTINGS, FAILED)],
  ] as const)(
    '%s throws no error with a message’s text or the token, whichever of its %i requests fails',
    async (_, requests, action) => {
      failed(1);
      await action();
      expect(cloudflare.requests).toHaveLength(requests);

      for (const kind of ['lost', 'unanswered'] as const) {
        for (let at = 1; at <= requests; at++) {
          cloudflare = new FakeCloudflare();
          vi.stubGlobal('fetch', cloudflare.fetch);
          failed(1);
          cloudflare.fault = { at, kind };
          const error: unknown = await action().catch((caught: unknown) => caught);

          expect(error).toBeInstanceOf(Error);
          const { message, stack, cause } = error as Error;
          expect(cause).toBeUndefined();
          // `eyJu` is how a message's body starts in base64.
          expect(`${message} ${stack}`).not.toMatch(/token-that|Grüße|eyJu/);
        }
      }
    },
  );

  it('names the action, the status and Cloudflare’s error code', async () => {
    failed(1);
    cloudflare.fault = { at: 2, kind: 'lost' };
    await expect(showFailedQueues(SETTINGS)).rejects.toThrow(
      `Cloudflare failed to count ${FAILED}: HTTP 500, code 10013`,
    );
  });
});
