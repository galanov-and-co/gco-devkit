// A request ended by its caller while undici is still sending it over HTTP/2 (tests/fixtures/h2-abort-child.mjs).
// Undici 8.10.2 (Node 26.9.0) resets such a stream by closing it and destroying it in one tick: the reset waits for
// the stream's `finish`, which never comes to a destroyed stream, so it is never sent. The server answers, Node
// takes the answer for a new stream nobody listens to, and the error that later closes the idle session is thrown
// on it, ending the process. The package holds a request its caller ended to its reply, then cancels the reply's
// body, so it never resets a stream before the reply. Runs in a child process against the build (`pnpm build`
// comes first), since the failure is an uncaught error.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';

const DIST = path.join(import.meta.dirname, '../../dist');
const CHILD = path.join(import.meta.dirname, '../fixtures/h2-abort-child.mjs');

it('a poll ended while its request is being sent over HTTP/2 does not crash the process', () => {
  const child = spawnSync(process.execPath, [CHILD, DIST], { encoding: 'utf8', timeout: 20_000 });
  expect(child.status, child.stderr).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    warm: 'in_progress',
    // The signal ended inside the window, once, and the poll rejected `aborted` at once.
    fired: 1,
    aborted: 'aborted',
    after: 'in_progress',
    // The ended request was held to its reply: the server answered all three.
    served: { requests: 3, replied: 3 },
  });
}, 30_000);
