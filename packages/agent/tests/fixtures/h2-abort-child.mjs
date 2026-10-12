// A child process for tests/integration/h2-abort.integration.test.ts: the built fal adapter polls a job over the
// runtime's own `fetch`, speaking HTTP/2 to a local server, and the poll's signal ends while its request is still
// being sent. Prints one JSON line and exits 0; an uncaught error ends it otherwise.
//
// Usage: node h2-abort-child.mjs <dist dir>
import diagnostics from 'node:diagnostics_channel';
import http2 from 'node:http2';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [dist] = process.argv.slice(2);
const { createFalMedia } = await import(
  pathToFileURL(path.join(dist, 'providers/fal/media.js')).href
);

// The server answers each request after 30 ms, whether or not the client has reset it since.
const server = http2.createServer();
const served = { requests: 0, replied: 0 };
server.on('stream', (stream) => {
  served.requests += 1;
  stream.on('error', () => undefined);
  setTimeout(() => {
    if (stream.closed || stream.destroyed) return;
    stream.respond({ ':status': 202, 'content-type': 'application/json' });
    stream.end(JSON.stringify({ status: 'IN_PROGRESS' }));
    served.replied += 1;
  }, 30);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${String(server.address().port)}`;

// The runtime's own dispatcher class, set up for HTTP/2 without TLS and a short idle timeout, so the session the
// poll used is closed with an error soon after it goes idle.
await fetch('data:,');
const current = globalThis[Symbol.for('undici.globalDispatcher.2')];
if (current === undefined) throw new Error('the runtime exposes no global dispatcher');
globalThis[Symbol.for('undici.globalDispatcher.2')] = new current.constructor({
  allowH2: true,
  useH2c: true,
  keepAliveTimeout: 200,
});

// The signal ends just after undici has opened the request's stream, before the stream has finished sending.
let armed;
let fired = 0;
diagnostics.subscribe('undici:client:sendHeaders', () => {
  if (armed === undefined) return;
  const abort = armed;
  armed = undefined;
  fired += 1;
  queueMicrotask(abort);
});

const media = createFalMedia({
  fetch: (input, init) => fetch(String(input).replace('https://queue.fal.run', origin), init),
});
const job = {
  endpoint: 'fal-ai/test',
  providerJobId: 'r1',
  responseUrl: 'https://queue.fal.run/fal-ai/test/requests/r1',
};
const access = { apiKey: 'a-test-key' };

const warm = await media.poll(access, job);
const ender = new AbortController();
armed = () => ender.abort(new Error('the run ended'));
let aborted;
try {
  await media.poll(access, job, { signal: ender.signal });
} catch (error) {
  aborted = error.kind;
}
const after = await media.poll(access, job);
// Past the reply to the ended request and past the session's idle timeout.
await new Promise((resolve) => setTimeout(resolve, 1000));
console.log(JSON.stringify({ warm: warm.status, fired, aborted, after: after.status, served }));
server.close();
process.exit(0);
