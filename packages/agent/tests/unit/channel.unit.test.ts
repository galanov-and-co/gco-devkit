// The single-consumer event stream both adapters push their sessions' events into.
import { describe, expect, it } from 'vitest';

import { Channel } from '../../src/harnesses/channel.js';

describe('Channel', () => {
  it('yields what was pushed, in order, and ends; a push after the end is dropped', async () => {
    const channel = new Channel<number>();
    channel.push(1);
    const read = (async () => {
      const seen: number[] = [];
      for await (const value of channel) seen.push(value);
      return seen;
    })();
    await new Promise((resolve) => setImmediate(resolve));
    channel.push(2);
    channel.end();
    channel.push(3);
    expect(await read).toEqual([1, 2]);
  });
});
