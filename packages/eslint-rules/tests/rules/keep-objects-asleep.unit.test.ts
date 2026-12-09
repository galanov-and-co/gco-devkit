/**
 * Tests for keep-objects-asleep rule
 *
 * The rule flags, in the files a host's lint config names as object code, what keeps a Durable
 * Object awake: a timer (`setTimeout`, `setInterval`), a standard WebSocket `accept()` and an
 * outbound WebSocket. A `// keep-awake: <reason>` line directly above the flagged line passes it;
 * the comment without a reason, or not directly above, fails.
 *
 * Imports the BUILT rule (dist/) — run `pnpm build` first (quality:local does).
 */

import * as tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import globals from 'globals';

import rule from '../../dist/plugin/rules/keep-objects-asleep.js';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

const tsRuleTester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
  },
});

ruleTester.run('keep-objects-asleep', rule, {
  valid: [
    // The alarm is how an object waits: it sleeps until the time comes
    'await this.ctx.storage.setAlarm(Date.now() + 60_000);',
    // The hibernation API accepts a socket and lets the object sleep between messages
    'const [client, server] = Object.values(new WebSocketPair()); this.ctx.acceptWebSocket(server);',
    // Clearing a timer keeps nothing awake
    'clearTimeout(handle); clearInterval(handle);',
    // A local function of the same name is not the global timer
    'function setTimeout(fn) { return fn(); } setTimeout(run);',
    'const setInterval = (fn) => fn(); setInterval(run);',
    // A method of that name on another object is not the global timer
    'request.setTimeout(5000);',
    // `self` bound to `this` is not the global object
    'const self = this; self.setTimeout(5000);',
    // A local `scheduler` is not the Workers runtime's
    'const scheduler = makeQueue(); await scheduler.wait(10);',
    // Destructuring from something other than the global object
    'const { setTimeout } = options; setTimeout(run);',
    // `accept` with an argument is not the standard WebSocket accept
    'form.accept(file);',
    // An object is never itself a WebSocket: its own `accept` method is not the standard accept
    'await this.accept();',
    'this.accept({ userId });',
    // Reading an `accept` property calls nothing
    'const header = request.headers.accept;',
    // A computed `accept` key is a variable, not the method name
    'socket[accept]();',
    // A timer imported from elsewhere than node's timers is not a global timer
    "import { setTimeout } from './my-timers.js'; setTimeout(run);",
    // The exception: a reason directly above the line
    `// keep-awake: batch sends every 50 ms while messages flow
this.flush = setInterval(() => this.send(), 50);`,
    `// keep-awake: the client library speaks only the standard WebSocket API
server.accept();`,
    `// keep-awake: outbound socket to the exchange feed, which can never hibernate
const feed = new WebSocket('wss://feed.example.com');`,
    // The exception indented with its code
    `class Room {
  start() {
    // keep-awake: batch sends every 50 ms
    this.timer = setTimeout(() => this.flush(), 50);
  }
}`,
    // One reason covers every flagged call on the line below it
    `// keep-awake: debounce while the socket is open
clearTimeout(t); t = setTimeout(run, 50);`,
    // No space after the slashes, and extra space after the colon, still carry the reason
    `//keep-awake:   batch sends
setTimeout(run, 50);`,
  ],

  invalid: [
    // Timers
    {
      code: 'setTimeout(() => this.tick(), 1000);',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: 'const id = setInterval(poll, 1000);',
      errors: [{ messageId: 'timer', data: { name: 'setInterval' } }],
    },
    // Through the global object
    {
      code: 'globalThis.setTimeout(run, 10);',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: 'self.setInterval(run, 10);',
      errors: [{ messageId: 'timer', data: { name: 'setInterval' } }],
    },
    // A timer passed on, not called, still starts one
    {
      code: 'const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    // Node's timers, under nodejs_compat
    {
      code: "import { setTimeout } from 'node:timers/promises'; await setTimeout(50);",
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: "import { setInterval as every } from 'node:timers'; every(run, 50);",
      errors: [{ messageId: 'timer', data: { name: 'setInterval' } }],
    },
    {
      code: "import timers from 'timers'; timers.setTimeout(run, 50);",
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: "import * as timers from 'timers/promises'; await timers.setTimeout(50);",
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    // The standard WebSocket accept
    {
      code: 'const [client, server] = Object.values(new WebSocketPair()); server.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'server?.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: "socket['accept']();",
      errors: [{ messageId: 'accept' }],
    },
    // A key written as a template literal with no expression is written out too
    {
      code: 'socket[`accept`](); globalThis[`setTimeout`](run, 10); await scheduler[`wait`](10);',
      errors: [
        { messageId: 'accept' },
        { messageId: 'timer', data: { name: 'setTimeout' } },
        { messageId: 'timer', data: { name: 'scheduler.wait' } },
      ],
    },
    // The standard accept with its options
    {
      code: 'server.accept({ allowHalfOpen: true });',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'server.accept({});',
      errors: [{ messageId: 'accept' }],
    },
    // An outbound socket through a fetch upgrade is flagged at its accept, as outbound: it never hibernates
    {
      code: "const res = await fetch(url, { headers: { Upgrade: 'websocket' } }); res.webSocket.accept();",
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const res = await fetch(url); res.webSocket?.accept({ allowHalfOpen: true });',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: '(await fetch(url)).webSocket.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    // A service binding's or stub's fetch is a fetch too
    {
      code: 'const resp = await this.env.FEED.fetch(request); resp.webSocket.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    // ...also when the upgrade's socket is held in a variable first, as Cloudflare's outbound example does
    {
      code: "const resp = await fetch(url, { headers: { Upgrade: 'websocket' } }); const ws = resp.webSocket; ws.accept();",
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const resp = await fetch(url); const { webSocket } = resp; webSocket.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const resp = await fetch(url); const { webSocket: ws } = resp; ws?.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const { webSocket } = await fetch(url); webSocket.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    // A server socket kept in a property named webSocket is not outbound: it can hibernate with ctx.acceptWebSocket()
    {
      code: 'this.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'session.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'const server = this.webSocket; server.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'const { webSocket } = session; webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    // A response not awaited from a call is not traced: the accept message names both remedies
    {
      code: 'res.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    // An awaited call that is not a fetch returns no fetch response: a session's server socket keeps accept
    {
      code: 'const session = await this.getSession(id); session.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'const { webSocket } = await this.loadSession(id); webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: 'const room = await this.ctx.blockConcurrencyWhile(() => this.load()); room.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    {
      code: '(await loadRoom(id)).webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    // ...a helper that wraps a fetch included: the rule reads only the call it sees
    {
      code: 'const resp = await this.connect(url); resp.webSocket.accept();',
      errors: [{ messageId: 'accept' }],
    },
    // A stub's fetch, held in a variable, is a fetch
    {
      code: 'const resp = await stub.fetch(request); const { webSocket: ws } = resp; ws.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: "const resp = await stub['fetch'](request); resp.webSocket.accept();",
      errors: [{ messageId: 'outbound' }],
    },
    // A socket from anywhere else keeps the accept message, which names both remedies
    {
      code: 'const ws = getSocket(); ws.accept();',
      errors: [{ messageId: 'accept' }],
    },
    // The Workers runtime's own timer
    {
      code: 'await scheduler.wait(1000);',
      errors: [{ messageId: 'timer', data: { name: 'scheduler.wait' } }],
    },
    // Destructured from the global object
    {
      code: 'const { setTimeout } = globalThis; setTimeout(run, 5);',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: 'const { setInterval: every } = self; every(run, 5);',
      errors: [{ messageId: 'timer', data: { name: 'setInterval' } }],
    },
    // Through node's `timers` `promises` export
    {
      code: "import { promises } from 'node:timers'; await promises.setTimeout(5);",
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    // An outbound WebSocket
    {
      code: "const ws = new WebSocket('wss://feed.example.com');",
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: "const ws = new globalThis.WebSocket('wss://feed.example.com');",
      errors: [{ messageId: 'outbound' }],
    },
    // The comment without a reason fails
    {
      code: `// keep-awake:
setTimeout(run, 50);`,
      errors: [{ messageId: 'missingReason' }],
    },
    // Only spaces after the colon is no reason
    {
      code: '// keep-awake:    \nsetTimeout(run, 50);',
      errors: [{ messageId: 'missingReason' }],
    },
    {
      code: `// keep-awake
server.accept();`,
      errors: [{ messageId: 'missingReason' }],
    },
    // The comment not directly above fails: a blank line between
    {
      code: `// keep-awake: batch sends

setTimeout(run, 50);`,
      errors: [{ messageId: 'timer' }],
    },
    // ...a line of code between
    {
      code: `// keep-awake: batch sends
const n = 50;
setTimeout(run, n);`,
      errors: [{ messageId: 'timer' }],
    },
    // ...on the same line, after the code
    {
      code: 'setTimeout(run, 50); // keep-awake: batch sends',
      errors: [{ messageId: 'timer' }],
    },
    // ...trailing code on the line above
    {
      code: `start(); // keep-awake: batch sends
setTimeout(run, 50);`,
      errors: [{ messageId: 'timer' }],
    },
    // ...as a block comment
    {
      code: `/* keep-awake: batch sends */
setTimeout(run, 50);`,
      errors: [{ messageId: 'timer' }],
    },
    // ...above a statement whose flagged call starts on a later line
    {
      code: `// keep-awake: batch sends
schedule(
  setTimeout(run, 50),
);`,
      errors: [{ messageId: 'timer' }],
    },
    // A comment that only mentions keep-awake is not the exception
    {
      code: `// see keep-awake: in the cost page
setTimeout(run, 50);`,
      errors: [{ messageId: 'timer' }],
    },
    // Every flagged node is reported
    {
      code: `const a = setTimeout(run, 1);
const b = setInterval(run, 1);
server.accept();
const ws = new WebSocket(url);`,
      errors: [
        { messageId: 'timer', line: 1 },
        { messageId: 'timer', line: 2 },
        { messageId: 'accept', line: 3 },
        { messageId: 'outbound', line: 4 },
      ],
    },
  ],
});

tsRuleTester.run('keep-objects-asleep (TypeScript)', rule, {
  valid: [
    // A timer's type, read by `typeof`, starts no timer
    'class Room { private timer: ReturnType<typeof setTimeout> | undefined; }',
    'type Every = typeof globalThis.setInterval;',
    // A WebSocket type annotation opens no socket
    'class Room { private socket: WebSocket | null = null; }',
    // The exception in a class body
    `export class Room extends DurableObject {
  start(): void {
    // keep-awake: batch sends every 50 ms while messages flow
    this.timer = setTimeout(() => this.flush(), 50);
  }
}`,
  ],
  invalid: [
    {
      code: `export class Room extends DurableObject {
  async fetch(): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    this.timer = setInterval(() => this.ping(server), 30_000);
    return new Response(null, { status: 101, webSocket: client });
  }
}`,
      errors: [
        { messageId: 'accept', line: 4 },
        { messageId: 'timer', line: 5 },
      ],
    },
    {
      code: '(server as WebSocket).accept();',
      errors: [{ messageId: 'accept' }],
    },
    // A non-null or type assertion on the upgrade's socket is still that socket
    {
      code: 'const resp = await fetch(url); const ws = resp.webSocket!; ws.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const resp = (await fetch(url)) as Response; const ws = resp.webSocket as WebSocket; ws.accept();',
      errors: [{ messageId: 'outbound' }],
    },
    {
      code: 'const ws = new WebSocket(url) as WebSocket;',
      errors: [{ messageId: 'outbound' }],
    },
  ],
});

// A host's lint config declares the runtime's globals: the worker template passes `globals.serviceworker`, which
// holds `setTimeout`, `setInterval` and `WebSocket`. A declared global is still the runtime's timer.
const workerGlobalsRuleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    globals: { ...globals.serviceworker, scheduler: 'readonly' },
  },
});

workerGlobalsRuleTester.run('keep-objects-asleep (worker globals)', rule, {
  valid: [
    'await this.ctx.storage.setAlarm(Date.now() + 60_000);',
    // A local declaration still shadows the global
    'function setTimeout(fn) { return fn(); } setTimeout(run);',
    'const setInterval = (fn) => fn(); setInterval(run);',
    'const scheduler = makeQueue(); await scheduler.wait(10);',
    `// keep-awake: batch sends every 50 ms while messages flow
this.flush = setInterval(() => this.send(), 50);`,
  ],
  invalid: [
    {
      code: 'this.t = setTimeout(run, 5); this.i = setInterval(run, 5);',
      errors: [
        { messageId: 'timer', data: { name: 'setTimeout' } },
        { messageId: 'timer', data: { name: 'setInterval' } },
      ],
    },
    {
      code: 'globalThis.setTimeout(run, 5);',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
    {
      code: 'await scheduler.wait(1000);',
      errors: [{ messageId: 'timer', data: { name: 'scheduler.wait' } }],
    },
    {
      code: "const ws = new WebSocket('wss://feed.example.com');",
      errors: [{ messageId: 'outbound' }],
    },
  ],
});

// A script, as a `/* global */` comment or a classic worker would declare them, resolves globals in the global scope
const scriptRuleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2022,
    sourceType: 'script',
    globals: globals.serviceworker,
  },
});

scriptRuleTester.run('keep-objects-asleep (script)', rule, {
  valid: ['function setTimeout(fn) { return fn(); } setTimeout(run);'],
  invalid: [
    {
      code: '/* global setInterval */ setInterval(run, 5);',
      errors: [{ messageId: 'timer', data: { name: 'setInterval' } }],
    },
    {
      code: 'setTimeout(run, 5);',
      errors: [{ messageId: 'timer', data: { name: 'setTimeout' } }],
    },
  ],
});
