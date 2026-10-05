import { describe, expect, it } from 'vitest';

import { EventQueue } from '../../src/queue.js';

describe('EventQueue', () => {
  it('buffers items pushed before a read, hands one to a waiting reader, and ends after the buffer drains', async () => {
    const queue = new EventQueue<number>();
    queue.push(1);
    const iterator = queue[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({ value: 1, done: false });
    const waiting = iterator.next();
    queue.push(2);
    expect(await waiting).toEqual({ value: 2, done: false });
    queue.push(3);
    queue.end();
    expect(queue.isEnded).toBe(true);
    expect(await iterator.next()).toEqual({ value: 3, done: false });
    expect(await iterator.next()).toEqual({ value: undefined, done: true });
  });

  it('ends a waiting reader, ignores pushes and a second end after it', async () => {
    const queue = new EventQueue<number>();
    const iterator = queue[Symbol.asyncIterator]();
    const waiting = iterator.next();
    queue.end();
    expect(await waiting).toEqual({ value: undefined, done: true });
    queue.push(4);
    queue.end();
    expect(await iterator.next()).toEqual({ value: undefined, done: true });
  });

  it('return() drops the buffer and ends the queue', async () => {
    const queue = new EventQueue<number>();
    queue.push(1);
    const iterator = queue[Symbol.asyncIterator]();
    expect(await iterator.return?.()).toEqual({ value: undefined, done: true });
    expect(queue.isEnded).toBe(true);
    expect(await iterator.next()).toEqual({ value: undefined, done: true });
  });
});
