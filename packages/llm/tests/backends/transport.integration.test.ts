// #481: the real `spawn` of a binary that does not exist emits `error` and no `exit`; a pending call still settles.
import { describe, expect, it } from 'vitest';

import { CodexTransport, type JsonRpcErrorShape } from '../../src/backends/transport.js';

describe('CodexTransport on a missing binary (#481)', () => {
  it('rejects a pending call within 1 s naming ENOENT', async () => {
    const transport = new CodexTransport({ command: '/nonexistent/codex' });
    const closed = new Promise<JsonRpcErrorShape>((resolve) => transport.onClose(resolve));
    const rejected = await transport.request('initialize', {}).then(
      () => undefined,
      (reason: unknown) => reason as JsonRpcErrorShape,
    );
    expect(rejected?.message).toContain('ENOENT');
    expect((await closed).message).toContain('ENOENT');
  }, 1_000);
});
