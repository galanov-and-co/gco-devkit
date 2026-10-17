// P6 (D16): a picture part of `run()`'s input is bytes or an `https` link, with an optional `detail`. Codex passes a
// link through and refuses a part naming `detail`, `invalid`, `sent: false`. Pi's side, where `detail` is sent, is
// that package's tests/unit/pictures.unit.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HarnessInput } from '../../../agent/src/contracts.js';
import { PIXEL } from '../../../agent/tests/fake/fal-queue.js';
import { codexSpec, startCodex } from '../fake/codex-session.js';

const LINK = 'https://pictures.example/p.png?X-Amz-Signature=secret-part';

afterEach(() => vi.restoreAllMocks());

describe('a picture on Codex (P6)', () => {
  it('Codex sends a link as its URL', async () => {
    const started = startCodex(codexSpec(), [{ type: 'image', data: new URL(LINK) }]);
    await vi.waitFor(() => expect(started.server().paramsOf('turn/start')).toHaveLength(1));
    expect(started.server().paramsOf('turn/start')[0]?.['input']).toEqual([
      { type: 'image', url: LINK },
    ]);
  });

  const DETAILED: HarnessInput = [
    { type: 'text', text: 'look' },
    { type: 'image', mediaType: 'image/png', data: PIXEL, detail: 'low' },
  ];

  it('Codex refuses a part naming detail as invalid, sent: false, and starts nothing', async () => {
    const started = startCodex(codexSpec(), DETAILED);
    await vi.waitFor(() => expect(started.done()).toBe(true));
    await started.session.close();
    expect(started.events).toEqual([
      {
        type: 'error',
        error: expect.objectContaining({
          kind: 'invalid',
          sent: false,
          message: 'codex takes no detail on a picture: image part 1 names one',
        }) as unknown,
      },
    ]);
    expect(started.server(0)).toBeUndefined();
  });
});
