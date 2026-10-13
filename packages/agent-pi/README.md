# @galanov-and-co/agent-pi

The Pi harness of [`@galanov-and-co/agent`](../agent/README.md): `pi({ auth: { provider: 'fal', apiKey } })` builds it, and
`createAgent` takes it under the name `pi`. It runs each session in the host's own process, on
`@earendil-works/pi-ai` and `@earendil-works/pi-durable`, and sends its model requests to fal's OpenRouter endpoint
(`https://fal.run/openrouter/router/openai/v1`). There is no vendor process and no login.

**Requires Node >= 22.19.0**, the floor Pi's packages declare. The root entry, `dist/index.js`, is the server build;
a Cloudflare Worker gets the edge build, `dist/edge.js`, which is also `@galanov-and-co/agent-pi/edge`
([At the edge](#at-the-edge)). The edge build runs in a Worker and does not run on Hermes.

## Install

```bash
pnpm add @galanov-and-co/agent @galanov-and-co/agent-pi
```

The package holds its vendor packages as its own dependencies, each pinned at one exact version, and names the core
as a peer: install the two side by side. The core holds no vendor package, so a host installs only the harnesses it
passes to `createAgent`.

Design: `devkit/overview/agent.md` in the [gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus, and the
RFC and decisions it links. Everything a run does once it has started, the tools, the event log, sessions, routing
and media, is the core's: [`@galanov-and-co/agent`](../agent/README.md).

In this file a path under `src/` or `tests/` is this package's, but for the ones the text gives to the core.

Under pnpm, three packages this one brings carry build scripts, and `pnpm install` ends `ERR_PNPM_IGNORED_BUILDS`
until the consumer rules on each: `@google/genai` and `protobufjs`, through `pi-ai`, and `esbuild`, through `chord`.
The package needs none of the scripts, so `false` is enough for each, in the consumer's `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  '@google/genai': false
  esbuild: false
  protobufjs: false
```

The package pins `pi-ai`, `pi-durable` and `chord` at one exact version and is tested on the set its lockfile holds.
The Pi packages name each other by caret ranges: a fresh pnpm install keeps the pinned three as the only copies, and
`pi-telemetry`, which only `pi-ai` names, resolves to the newest release that range allows. A consumer holds the
tested set with `overrides` naming the four packages at the pinned version.

## Usage

```typescript
import { createAgent } from '@galanov-and-co/agent';
import { pi } from '@galanov-and-co/agent-pi';

const agent = createAgent({
  harnesses: { pi: pi({ auth: { provider: 'fal', apiKey } }) },
});

for await (const event of agent.run({
  input: 'Say hello.',
  model: { harness: 'pi', id: 'openai/gpt-5-nano' },
})) {
  if (event.type === 'done' || event.type === 'error') console.log(event);
}
```

`pi()` starts nothing and sends nothing. The key is passed in code, and only there: neither this package nor the
core reads a credential from the environment. A host that does not install this package cannot name `pi` in
`harnesses`: the import does not resolve, and a harness given as its auth alone does not type-check and is refused
by `createAgent`. The same fal key serves the core's media calls ([Media](../agent/README.md#media)).

## What the harness does

- **The key is passed in code, and only there.** The package reads no credential from the environment: a fal,
  OpenRouter or OpenAI key in the host's environment is never used, and `createAgent` throws when `apiKey` is
  missing or empty. The key reaches a request as `Authorization: Key <key>` and nothing else: no transcript, log
  event or setting holds it. Pi's subscription logins are not used, and the package's bundle holds none of Pi's OAuth code
  (`tests/boundary/pi-imports.unit.test.ts`).
- **A run names Pi's model exactly:** `model: { harness: 'pi', id: 'openai/gpt-5-nano', effort: 'low' }`, with any
  model id fal's endpoint serves. No text category resolves to Pi; the one media category, `image-high`, is a Pi
  cell, which `image()` sends to fal's media adapter on the same key ([Media](../agent/README.md#media)).
- <a id="pictures"></a>**Pictures.** An image part of `input` is a picture as bytes,
  `{ type: 'image', mediaType, data: Uint8Array }`, or as a link, `{ type: 'image', data: new URL('https://…') }`.
  `mediaType` is an `image/*` type with no parameter, such as `image/png`. `run()` refuses any other media type,
  and a link of any other scheme, as `invalid`, before anything is logged or sent, on every harness, and no error
  quotes a link.
  - **Bytes** are uploaded to fal's storage and signed, by the flow a media job's reference takes
    ([A reference given as bytes](../agent/README.md#media)): a private upload, then a link signed for `mediaUploadReuseS` (1 h), which
    the model request carries in place of the bytes. So the fal key needs `assets:read` here too. Each model request
    signs anew, a retry's included; the bytes are uploaded once while the upload has an hour of its life left. An
    upload or a sign that fails sends no model request, and the turn ends with that failure's kind. A registry
    without fal's media adapter, which neither build is, sends the bytes inline as a data URL.
  - **A link** is sent as it is. It reaches fal and the model's vendor, which fetches it, so anyone who holds it
    can read what it names for as long as it serves: pass one that is public, or signed and short-lived.
  - **`detail: 'low' | 'high'`** on a part says how much of the picture the model reads, and is written into the
    request's `image_url.detail`. Omitted, nothing is sent and the model reads the picture at its own default; there
    is no `auto`. Claude and Codex refuse a part that names it.
  - **What is kept.** The run's log, `events.jsonl` and `onEvent`, holds no input: neither a picture's bytes nor its
    link. Pi's transcript holds the conversation, so with `eventLogDir` the files under `<dir>/<runId>/pi/` hold
    each picture as it was given, bytes as base64 and a link as its text, for as long as the run's log is kept;
    without `eventLogDir` they are in memory and go with the run. The link signed for an upload is in no transcript
    and no event.
  - **Against fal's vision endpoint** (`openrouter/router/vision`), measured on one question, one picture and one
    model, 2026-10-12: a `run()` call with `detail: 'low'` and no `effort` took the same input and output tokens and
    the same cost by fal's figure, and gave the same answer. Two differences are kept. The detail level is the
    host's to name: that endpoint reads a picture at low detail without being asked, and the package sends none
    unless the part names one, because a level that fits one product's pictures is not the package's to choose. And
    a call's time spans more: it includes the upload of a picture given as bytes, which a host calling the endpoint
    itself makes before its call, since the upload happens inside the turn that needs it. No difference in tokens
    or cost is left. Measured again 2026-10-13 on the packed packages, with the picture as bytes and as a link, on
    Node and in `workerd`: each call took the endpoint's 532 input and 33 output tokens and its 0.002788 USD. The
    same call with no `detail`, at `effort: 'medium'`, took 3,868 input tokens and cost 0.030 USD as bytes and
    0.048 USD as a link, on 551 and 2,334 output tokens: the difference from the endpoint is the detail level and
    the effort, not how the picture travels.
- **What each level gives:**

  | `tooling` | Built-in tools                                                             | Settings and MCP servers                                                                                                                  |
  | --------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
  | `none`    | none                                                                       | none                                                                                                                                      |
  | `builtin` | `read`: `read`. `all`: `read`, `write`, `edit`, `bash`                     | none                                                                                                                                      |
  | `full`    | as `builtin` | nothing more: Pi has no workspace settings and no MCP servers. On an agent with `workspace: true` or `mcp` servers, `run()` throws "pi does not support workspace settings or mcp servers; start it at 'builtin'" |

  Our tools are offered at every level, after the built-in ones. The tools run in the host process's working
  directory, which is where a relative path starts and not a boundary: an absolute path, or one with `..`, names
  any file the process can reach. `bash` gets an allowlist of the host's environment and nothing else of it. In a Worker the `all` level
  has no `bash`, and the tools' working directory is the run's own folder, no more a boundary than the server's
  ([At the edge](#at-the-edge)).

- **Known gaps.** The `read` level has no search tool. The `read` tool refuses an image file: it answers with the
  tool error `unsupported_image` ("reading images is not supported"). An image in the run's `input` does reach the
  model ([Pictures](#pictures)). Pi's one background mechanism of its own is the compaction it starts beside a turn as the context nears
  the model's window. The adapter turns that band off (`compaction.backgroundTokens: 0`): a conversation over the
  threshold is compacted inside the turn, before its request, so a turn's end leaves no task running and no spend
  outside a turn. `bash` awaits its command, so nothing is cleaned at a turn's end: a process a `bash` command
  detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`.
- **Structured output.** A session with `output` sends the schema as a strict `response_format`, and the core
  checks the final answer again. The format is on the answering requests alone: a compaction's summary call goes
  out without it. The vendor constrains the answer to the schema, so a failing answer cannot be
  provoked on purpose; the `output-invalid` contract case is refused by design and replays a live capture of one.
- **Messages.** A message sent while the session's turn runs is steered into it, queued behind it for a turn of
  its own, or, when the run ended while the message was being stored, placed on the idle conversation with a run
  started for it. In each case Pi has stored it, so every such message is reported accepted, and the turn's end
  waits for the answer: a message stored as the turn ends keeps it open (`continues`), and its run is the session's
  next turn.
- **Errors and retries.** Pi's own retries are off: a `transient` failure (a refused connection, a cut stream, a
  5xx, no first byte) ends the turn, and the core retries it on the same conversation
  ([below](../agent/README.md#sessions-and-tasks)). A cut stream is a response whose connection closed mid-answer: the request was
  sent and may be billed, and the retry sends the turn again, so the answer's first part may be paid for twice. A
  request whose response has not started within 300 s is ended as `transient` too ("the model request got no
  first byte in 300 s") and retried the same way; the bound is on the wait for the response's status, twice the
  longest measured (148 s for a picture of 5.4 MB, its upload included), and a response that started is read for
  as long as it takes. A 401 or 403
  is `auth`, a 400 `invalid`, a 429 `limit`, a content-policy body `refusal`. Pi reports a failed request as one
  string, so no Pi error carries a reset time or a retry delay. A turn fails on what its run ended with: a context
  overflow Pi recovers from by compacting the conversation and asking again ends the turn with the answer, the
  summary call's tokens and cost in it.
- **Cost.** Every request that left for fal carries a cost, a failed one and a retried one included, each in the
  turn that made it, a compaction's summary call too:
  - `source: 'reported'` is fal's own figure: the `usage.cost` its stream states beside the token counts, in USD,
    taken as stated. A turn is `reported` when every request in it was and their figures are its whole cost. A
    turn in which Pi compacted the conversation is labelled `estimated` even where fal stated every figure: the
    summary call's figure is in the turn's cost, and its label does not reach the turn.
  - `source: 'estimated'` is the package's figure, where fal's stream stated none: the tokens fal counted, at the
    prices of the core's `src/providers/fal/prices.ts`, cache reads and cache writes at their own rates. A request that failed
    before fal counted any token (a cut stream, an error status) is estimated from the input tokens of the request
    as the package built it, its output taken as zero: the characters of its messages, tools and response format
    at four a token, and each picture given as bytes at one token per 750 pixels. That count is the package's own
    and no tokenizer's, and the figure bounds what fal charged from neither side. After a cut stream it can be far
    under: fal goes on generating for a request whose response the host never read, and charges for it. One
    request whose response was withheld was estimated at 0.00000075 USD, and fal's own stream, read beside the
    package, stated 0.00002065 USD for it. After an error status fal may have charged nothing, and the figure is
    then over.
  - `source: 'unknown'`, with no `usd` and never 0, where neither can be had: a model the price file does not
    hold, cache tokens it has no rate for, a failed request carrying a picture given as a link, whose size the
    package cannot read, or a request that left and whose stream the package failed to carry to its end. A turn
    with one such request is `unknown`, and so is a turn whose figures come to 0.

  A request that never left (an upload that failed, or a connection that failed with `ENOTFOUND`, `EAI_AGAIN` or
  `ECONNREFUSED`) has no cost. A turn that failed with no request sent says so: its error carries `sent: false`,
  its `turn.finished` an `unknown` cost, and it is no part of the run's total. In a Worker a failed connection
  names no cause, so such a request counts as sent and is estimated from its input. A turn an error cut off
  logs the tokens and cost counted up to the cut, and so does a stopped turn; a killed turn logs none
  ([Stopping](../agent/README.md#sessions-and-tasks)). A run's `done.cost` is the sum of its turns, retried ones
  included, but for a turn whose error carries `sent: false`: `reported` when every turn summed is and no job adds
  to it, `unknown` when one of them or a job is, else `estimated`. The final `error` event of a failed run carries
  no total: its turns' costs are in the log's `turn.finished` events.
  - **The price file** holds USD per million tokens for `openai/gpt-5-nano` and `openai/gpt-5.6-sol`: the rates
    OpenRouter lists for the model, since fal's endpoint is a proxy to it and fal publishes no per-token price,
    each with the page it was read from and the date. Where fal's own stated figures differ from the listed
    rates, the entry carries a correction with its evidence, and the estimate is the listed rate times it: for
    `openai/gpt-5.6-sol` the listed rates are a discounted price fal does not pass on, and fal charges twice them. A model a host uses and the file lacks is `unknown`
    until its rates are added there.
  - **What to reserve.** One call sends up to four requests, each possibly paid: the first and three retries
    ([The retry](../agent/README.md#sessions-and-tasks)). A host that guards spend reserves for all four.
- **Stop and kill.** Both abort the conversation. `stop()` waits for it to settle; `kill()` ends the session at
  once. Pi is closed when the last open session of a run closes. If that close fails, the log carries one
  `session.closeFailed` for that session; a session started after it, a retry's included, and the run's end go on
  unaffected. On Node, a Pi model request still waiting for its reply when the run stops is held, and keeps the host
  process up for up to 10 s ([Every request ends](../agent/README.md#every-request-ends)).
- **Transcripts.** With `eventLogDir`, a run's conversations are kept as JSONL under `<dir>/<runId>/pi/`, which is
  what continuing the run reads; they stay with the run's log. Without it they live in memory and go with the run.
  A continued run first aborts whatever each stored conversation still had in flight, so a request placed before
  the process died is not sent a second time.
- **What fal receives.** The request's URL and JSON body, and the headers below. A host passes no `fetch`: every
  request goes through the platform's, behind the package's wrapper. The package sends five. One is fal's own,
  `x-app-fal-disable-fallback: 1`, on every request: by fal's documentation it keeps fal from sending a failing
  request on to a fallback model. fal accepts it on this endpoint; no reroute could be made to happen, so its
  effect was not seen live. Four each have a value the package vouches for: `accept: application/json`, which the wrapper sets
  itself; `content-type`, only as `application/json`; `authorization`, only as the scheme and key this request
  was given in code; and, on an answering request, `x-session-id`, only as the random id (UUIDv7) Pi made for that
  conversation so the endpoint can keep it on one cache. That id holds nothing of the key, the host or the caller,
  and a summary call carries none. Any other value of the four, and every other header Pi and its client library
  would add, is dropped before the request leaves the package: whatever `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and
  `OPENAI_CUSTOM_HEADERS` hold in the host's environment, every request has the same header names and values as
  with them unset. Dropped too are the library's runtime and package-version headers, and Pi's `user-agent`, which names the host's
  operating system, its release and its CPU architecture. The platform's `fetch` then adds its own, which the
  package cannot remove. On Node they are `user-agent: node`, `accept-language`, `accept-encoding`,
  `sec-fetch-mode`, `connection`, `content-length` and `host`, which name the runtime and nothing of the host. In a
  Worker they are `cf-worker`, `content-length` and `host`: that list was measured in local `workerd`, where
  `cf-worker` holds a placeholder. A deployed Worker was not measured. What follows is Cloudflare's statement, from
  its HTTP headers reference (https://developers.cloudflare.com/fundamentals/reference/http-headers/, the parts on
  `CF-Worker` and on `CF-Connecting-IP` in Worker subrequests), and not a measurement. Every subrequest a Worker makes
  with `fetch` carries `CF-Worker`, set to the name of the zone that owns the Worker. It also carries client address
  headers, by where it goes: to a host outside Cloudflare, `CF-Connecting-IP` and `x-real-ip` hold the address of the
  client that called the Worker; to another zone on Cloudflare, `CF-Connecting-IP` holds one fixed address of
  Cloudflare's own, which the reference gives; to the Worker's own zone, `CF-Connecting-IP` holds the value of
  `x-real-ip`, the client's address. Which of these fal's host is was not found out. So take it that a request can
  tell fal the zone's name and the address of the Worker's caller. The body is the package's alone to shape: it sets
  Pi's prompt-cache retention itself, so `PI_CACHE_RETENTION` in the host's environment changes nothing in it. The URL
  is the endpoint's, from the provider's declaration: a base URL that is not an absolute `http(s)` URL is refused as
  `invalid` before any request, and `OPENAI_BASE_URL` is never read.

### Measured live

Each scenario ran against real fal on 2026-10-13 (UTC), from the packed core and this package installed in a scratch
host outside every repository, on Node 26.9.0. The host replaced `globalThis.fetch`, which the package looks up at
each request, to read each request and to cut or withhold a response. The model is `openai/gpt-5-nano` at
`effort: 'low'`, and `openai/gpt-5.6-sol` with no effort for the two pictures.

| Scenario | Result |
| -------- | ------ |
| A turn that succeeds | `done`, `reported` at the `usage.cost` of fal's final chunk (0.00003025 USD for 13 input and 74 output tokens) |
| fal's figure removed from the stream by the host | `done`, `estimated` at 0.00002225 USD, the figure fal had stated |
| The first response cut mid-answer | That turn `error`, `transient` ("terminated"), `estimated` from its input at 0.0000013 USD; sent again after 5.9 s; `done`, the total 0.0006623 USD `estimated`, the sum of both turns |
| The first response cut after fal's final chunk, before the stream's end | That turn `error`, `transient`, `reported` at fal's 0.00002065 USD; sent again; `done`, the total 0.0000554 USD `reported`, the sum |
| Every response cut | Four requests, after waits of 4.5 s, 21.5 s and 70.5 s; the run ends `error`, `transient`, with four attempts and no total; the four `turn.finished` events sum to 0.00001205 USD, `estimated` |
| The first response withheld | That turn `error`, `transient` at 300 s ("the model request got no first byte in 300 s"); sent again after 4.1 s; `done` |
| Each chat request, a retry's included | `x-app-fal-disable-fallback: 1`, and the five header names [What fal receives](#what-the-harness-does) lists |
| A picture as bytes, 5,395,721 bytes, `detail: 'low'` | Initiate, `PUT`, sign, then the chat request with a link: 532 input tokens, 0.002788 USD, `reported`, 10.8 s |
| The same picture as a link | One chat request: 532 input tokens, 0.002788 USD, `reported`, 3.3 s |

Not reproduced live, each with the test that covers it:

| Scenario | Covered by |
| -------- | ---------- |
| A model the price file lacks, with no figure from fal: `unknown` | `tests/unit/pi-cost.unit.test.ts` |
| A failed request carrying a picture given as a link: `unknown` | `tests/unit/pi-cost.unit.test.ts` |
| An error status from fal, estimated from the input | `tests/unit/pi-cost.unit.test.ts` |

## At the edge

A Cloudflare Worker runs the core's edge build with this package's: Pi on a fal key, fal's media adapter on that
key ([Media](../agent/README.md#media)), and nothing else. Under the `workerd` condition both package names resolve
to their edge builds. The core's edge build has no file system of its own: `pi()` of this package's edge build
brings the environment a Worker's sessions work in and the file system a run's folder is written on, and
`createAgent` refuses a config in which no harness brings one.

```typescript
import { builtin, createAgent, onEvent } from '@galanov-and-co/agent';
import { pi } from '@galanov-and-co/agent-pi';

export default {
  async fetch(request: Request, env: { FAL_API_KEY: string }): Promise<Response> {
    const agent = createAgent({
      harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: env.FAL_API_KEY } }) },
      tools: [builtin('all')],
      eventLog: [onEvent((event) => console.log(JSON.stringify(event)))],
    });
    const run = agent.run({
      input: await request.text(),
      model: { harness: 'pi', id: 'openai/gpt-5-nano' },
    });
    for await (const event of run) if (event.type === 'done') return new Response(event.text);
    return new Response('the run failed', { status: 502 });
  },
};
```

- **The import name is the package's.** Wrangler bundles with the `workerd` condition, under which
  `@galanov-and-co/agent` resolves to `dist/edge.js`. Any other bundler reaches the same build as
  `@galanov-and-co/agent/edge`. TypeScript follows the same condition: a Worker's `tsconfig.json` sets
  `customConditions: ["workerd"]` and is given the edge build's types, so an import the build lacks fails to
  compile. Without it TypeScript shows the server build's types, and such an import fails only at the bundle.
- **Compatibility date.** A Worker with `compatibility_date` `2026-08-04` or later needs no flag: from that date
  `nodejs_compat` is on by default, and the edge build needs it for `node:fs`, `node:os`, `node:util` and
  `process.getBuiltinModule`. With an earlier date the Worker fails to start (`No such module "node:fs"`) unless it
  sets `compatibility_flags: ["nodejs_compat"]` on a date of `2025-09-15` or later. `tests/boundary/` names every
  Node built-in the build loads, the module that loads it and why. That check reads the bundle's text. It counts every
  `node:` specifier, and a bare built-in name given to `import()`, to `require()`, to the bundler's `__require`, to
  what `createRequire` returns, or to a named function that passes its argument on to one of those, through any number
  of such functions. It reads no other form: a bare name given to a loader that is held as a property or passed as a
  value is not counted. Such a loader still shows, as a `dynamic` load in the function that holds its `import()` or
  `require()`, or as the `node:module` import that `createRequire` comes from, and each of those needs a row.
  `tests/boundary/edge-scan.ts` lists the forms of both sets.
- **It does not run on Hermes**, nor in any runtime without those built-ins.
- **What it lacks.**
  - Claude and Codex: `createAgent` throws "claude is not available in the edge build: it needs Node and the Claude
    Code binary", and the same for `codex`. No text category has a cell there, so a run names Pi's model exactly,
    and `models()` holds each with `cells: []`; the one category the build routes is the media row `image-high`
    (the core's `tests/unit/routing-table.unit.test.ts`).
  - `bash`: a Worker has no shell and starts no process. `builtin('all')` gives `read`, `write` and `edit`;
    `builtin('read')` gives `read`.
  - `eventLogDir`: the entry does not export it. With no log on disk a run is not continued from one, and Pi's
    transcripts live in memory and go with the run.
  - The retry constants: the entry does not export `LIMIT_COOLDOWN_MS`, `RETRIES`, `RETRY_AFTER_MAX_MS`,
    `RETRY_DELAYS_MS`, `RETRY_JITTER` or `RETRY_NOTE`. A run retries as on the server.
- **The run folder.** The file tools' working directory is the run's folder, `/tmp/agent/<runId>/`, where an
  `input` file part is written too. It is where a relative path starts, not a boundary: an absolute path, or one
  with `..`, names any file of the Worker's file system. How long `/tmp` keeps the folder was measured in local
  `workerd` only. There, in a Durable Object at compatibility date `2026-02-24`, the run folder outlived the request
  that made it: the object's alarm read it, the run read it after a wait of more than three minutes, and a later
  request read it (`tests/workers/durable/wait.workers.test.ts`). Nothing is claimed for Cloudflare's deployed
  runtime, or for a Worker outside a Durable Object. The live edge case (`tests/live/edge-media.live.test.ts`) runs
  a plain Worker in local `workerd`, and `image()` makes no run folder, so it measures nothing here.
- **Durable Objects.** Each Durable Object, and each request context, must use its own agent, made by its own
  `createAgent`. An agent shares its promises in flight: an upload that a later call on the same bytes joins, and a
  price read that a later job waits on. An agent shared across objects has one object await what another object's
  I/O context started, which workerd refuses; for that reason the Pi provider imports its chat module with the
  package, not at its first request. Several Durable Objects in one isolate can run at the same time, each with its
  own agent: two Pi runs in two objects of one isolate, started back to back, overlap, and each ends `done` with its
  own note read back (`tests/workers/durable/concurrent.workers.test.ts`). In local `workerd`, a Durable Object
  answered its request at once, then waited more than three minutes on an image job with a Pi run beside it, and was
  constructed once throughout (`tests/workers/durable/wait.workers.test.ts`). The object kept a heartbeat alarm
  armed, since Cloudflare's Durable Object lifecycle documentation says a pending timer alone does not keep an object
  in memory in production before 2026-10-01. Locally a pending timer alone did, so this `workerd` cannot show that
  case.
- **The file tools answer as on the server, over what was measured.** Each file method of the edge environment
  gives the answer `pi-durable`'s Node environment gives, the same value or error and the same files afterwards,
  for the states of a path the rows below name: missing, a file, a directory, a link to each, a path under a file.
  The known differences are listed after them. `workerd`'s own `node:fs` does not (its rename of a directory
  loses the directory, for one), so the environment looks before each call. `tests/workers/env-matrix.ts` lists
  the rows, and `tests/workers/env-edge.cases.ts` holds each to the Node answer, on Node and in `workerd`, but
  for the rows the known differences name.

  The edge build tells whether the runtime reads a path as a file URL from the file system alone, by a look
  through `node:fs` at `/%2e`, `/%2E` and the root directory's listing that writes nothing. It looks in
  `createAgent`. When the look does not decide, `createAgent` throws an `AgentError` of kind `invalid` whose
  `cause` is a `RuntimeUnknownError` (read `cause.name`), before a request is sent or a file is touched. The
  server build makes no look: it gives Node every path as it is.

  What the rule is held over, what is known to differ, and what was not measured.

  Measured. `tests/workers/env-matrix.ts` has 863 rows, and `tests/workers/env-edge.cases.ts` holds the edge
  environment to the Node environment's answer for each row, but for the rows the known differences name:

  - The methods: `absolutePath`, `joinPath`, `readTextFile`, `readTextLines`, `readBinaryFile`, `openTextLineReader`,
    `openBinaryReader` with and without `noFollow`, `writeFile`, `appendFile`, `truncateFile`, `flushFile`,
    `renameFile`, `fileInfo`, `listDir`, `openDirReader`, `canonicalPath`, `exists`, `createDir` recursive and not,
    `remove` with and without `recursive` and `force`, `createTempDir`, `createTempFile` and `exec`.
  - The entries a path names: a missing path, a file, an empty directory, a full directory, a link to each of those
    four, and a path under a file, under a missing directory, under a link to a directory, under a link to a file and
    under a link to a missing path. A rename takes every pair of them. More rows take a name of unusual characters, a
    name in another case, a hard link, a link by the form of its target, a path in a directory closed to writing, and
    a directory read page by page. The directory that is closed is the one the path is in, not the entry the path
    names.
  - Where: on one device; on macOS 26 as a user and on Debian 12 as a user and as uid 0, both with Node 26.9.0; and in
    `workerd` 1.20260815.1. The record, `tests/workers/env-matrix.node.json`, is macOS's. The unit tier measures the
    Node environment again beside the edge environment on the machine it runs on.
  - What is compared: whether the method answered a value or an error, the value, the error's code, and the files
    afterwards. An error's `message`, `path` and `cause` are not compared, and they differ.

  Known differences. Each line names the case that holds it: `cases` is `tests/workers/env-edge.cases.ts`, `devices`
  is `tests/unit/pi-env-edge-devices.unit.test.ts`, and a row is a row of the matrix. Where a part of a line has no
  case, the line says so.

  On Node and in `workerd`:

  - `~` is an ordinary name: a Worker has no home directory. Case: `cases`, "~ is an ordinary name".
  - `exec` answers `shell_unavailable` and `watch` answers `not_supported`: nothing runs a command or watches a file.
    Cases: `cases`, "what the edge has none of".
  - A rename is carried out in steps, so it is not atomic. A directory is moved entry by entry, and a link is made
    again at the destination. A file moved onto an entry goes into the destination's directory under a fresh name
    first; then the destination is removed, and the fresh name becomes the destination's. A rename is refused before
    anything is touched when its source and the directory of its destination are on two devices. So is a file moved
    onto a file in a directory that cannot be written, and a full directory moved onto an empty directory whose
    directory cannot be written. A failure of any other cause part-way leaves the steps done until then. A directory
    can be half moved: each of its entries is then under the source's name or under the destination's. A file whose
    first step fails leaves both as they were. One whose destination cannot be removed goes back under its name; when
    that move back is refused too, the file stays under the fresh name in the destination's directory, the destination
    stays, and the answer is the move back's refusal. One whose last step fails stays under the fresh name, with the
    destination gone. A link's destination is removed before the link is made again, so a failure there leaves the
    destination gone while the link keeps its name. A link whose own removal is refused after it was made again is
    left under both names, and a destination it was moved onto is replaced. Cases: `devices`, "a rename across two
    devices", "a rename whose source’s directory cannot be written", "a rename onto a path whose directory cannot be
    written", "a rename that fails part-way" and "a file onto a file within one device", over a file system made up
    for it. A later step that is refused was seen on a Node host, read by hand and held by no case: on macOS as a
    user, a link with the flag that forbids a change to it (`uchg`), and on Linux as uid 1000, another user's entries
    in a sticky directory. In `workerd` a rename into `/`, `/bundle` or `/dev` is refused before anything is touched.
    Case: `cases`, "is closed to writing".
  - Two mounts of one device have one device number, so a rename between them is not refused first. A file is refused
    there by the system's own rename, `EXDEV`, with nothing touched, as Node refuses it. A link, an empty directory
    and a directory of links are moved, where Node refuses. A directory that holds a file is half moved. A file onto a
    directory, a directory onto a file and a missing source keep the answers they have on one device, `is_directory`,
    `not_directory` and `not_found`, where Node answers `unknown` there. Cases: `devices`, "a rename between two
    mounts of one device", over a file system made up for it. On Linux this was read by hand, on two volumes of one
    device, and the three answers in the sentence before have that reading and no case.
  - A directory that is itself closed to writing and has entries is refused, `permission_denied`, before anything is
    touched, where Node moves it within its directory. A directory that holds a closed directory with entries is
    refused part-way, and what was made at the destination until then stays. One that holds a closed, empty directory
    is moved, as Node moves it. Cases: `devices`, "a rename of a directory that is itself closed to writing". Node's
    answers were read by hand, on macOS and on Linux as a user.
  - A directory that is closed to writing and empty is moved into another directory, onto a missing path and onto an
    empty directory, where Node refuses it, `permission_denied`. Within its own directory Node moves it too. Cases:
    `devices`, "an empty directory is moved into another directory" and "an empty directory is moved: only the
    directories around it are written". Node's answers were read by hand, on macOS as a user and on Linux as uid 1000.
  - A directory moved onto a missing path is a new directory there, so it has a new directory's mode and not the
    source's. One moved onto an empty directory has that directory's mode, where Node leaves the source's. Cases:
    `cases`, "a directory moved onto a missing path is a new directory there" and "a directory moved onto an empty
    directory has that directory’s mode".
  - A file moved onto the directory that holds it is refused as `is_directory`, as macOS's Node refuses it. Linux's
    Node answers `unknown`, the system's `ENOTEMPTY`. Case: `cases`, "a file moved onto the directory that holds it".
  - A full directory moved onto an empty directory in a directory closed to writing is refused, `permission_denied`,
    as Linux's Node refuses it. macOS's Node carries the move out. Case: the row "renameFile: fullDir onto emptyDir in
    a directory closed to writing".
  - A rename of the root directory to a missing name in a directory is refused: as `invalid` where that directory is
    on the root's device, and as `unknown`, the refusal of two devices, where it is on another. Node answers
    `is_directory` on macOS and `unknown` on Linux, each on one device and on two. The case takes either answer from
    Node, so which system gives which was read by hand; on two devices that was on a second APFS volume and on a
    `tmpfs` mount. Cases: `cases`, "a rename of the root directory"; `devices`, "the root directory moved".
  - A rename of a missing source answers `not_found`, as macOS's Node does: the source is looked at first. Linux's
    Node answers for the destination first: `not_directory` onto a path under a file, and `unknown` onto another
    device or inside a read-only file system. Cases: the rows "renameFile: missing onto underFile" and "renameFile:
    missing onto underLinkToFile"; `devices`, the two cases of a missing source. Linux's answer for a device and for
    a read-only file system was read by hand, on two `tmpfs` mounts and a read-only mount. macOS's answer for both
    was read by hand too, on a second APFS volume and on macOS's root directory.
  - An abort is seen before a method starts. The calls are synchronous, so a method that has started runs to its end,
    which has no case. Cases: `cases`, "an aborted context".
  - `noFollow` is a look at the path before the file is opened, not a flag of the open. A link put there between the
    look and the open is followed, which has no case. Cases: the rows of `openBinaryReader noFollow`.
  - A path through more than 40 links is refused as `unknown`. Node's limit is the platform's: 32 on macOS, 40 on
    Linux. Cases: `cases`, "a path through links".
  - A temporary directory is made under the environment's own temporary root, `/tmp` in a Worker, and its name is the
    prefix and a UUID. Case: `cases`, "createTempDir and createTempFile make new paths under the temporary root".
  - A method that makes a missing directory in a read-only file system answers `unknown`, the system's `EROFS`, where
    the Node environment's recursive `mkdir` answers `not_found`. Case: `devices`, "a missing directory in a read-only
    file system". Node's answer was read by hand, on macOS's root directory and on a read-only mount on Linux.
  - A modification time is one the environment sets when it writes. Cases: `cases`, "modification times".

  In `workerd` alone, from its file system:

  - Times. `workerd` keeps no modification time of its own, so a file other code wrote, and every directory, has 0.
    Pi's `read` tool takes a file of the same size and time after a read as before it to be unchanged, so it misses a
    same-size rewrite the Worker's own code makes meanwhile; that is a reading of the tool's code and has no case.
    Cases: `cases`, "a file other code wrote has the time the runtime keeps" and "a directory’s time is the
    runtime’s".
  - Sizes. A link and a directory have the size 0, where Node gives the length of the link's target and the platform's
    size of a directory. Case: `cases`, "a link’s size and a directory’s are the runtime’s".
  - Names. `workerd` reads a path as a file URL, in which two spellings can name one entry. The environment keeps one
    entry for one spelled name: it gives the runtime another spelling of a name that holds a backslash, a tab, a line
    break, a space or control character at its end, or a percent escape. The Worker's own `node:fs` does not reach
    such an entry with the spelled name: it lists `my%20notes.txt` as `my%2520notes.txt` and opens it as
    `my%252520notes.txt`. Three escapes are given as they are spelled, since the runtime keeps them and stores no
    character as one of them: in upper hex, that of NUL, of the separator, and of a byte outside ASCII that is part of
    no whole UTF-8 character (`%00`, `%2F`, `%80`). A name whose only escapes are of those, and any name without the
    characters above, is the entry the Worker's own code reaches with that name. Cases: `cases`, "one name, one
    entry"; `tests/workers/runtime-names.workers.test.ts`, which holds the record
    the core's `tests/workers/runtime-names.workerd.json` to the runtime; the core's `tests/unit/runtime-names.unit.test.ts`, "an entry the
    runtime lists under an escape it keeps".
  - Limits. A path of more than 4,096 characters as stored, where a character stored as an escape counts three for
    each of its bytes, or of more than 48 names, is refused as `unknown`. A name has no limit of its own, where Node
    refuses one of more than 255 bytes. Cases: `cases`, "a name of 300 characters", "a path of more than 48 names" and
    "workerd counts a path’s length as it stores it". A directory moved to where one of its entries would pass a limit
    is refused there, `unknown`, after the entries before it were moved, so it is half moved. Cases: `cases`, "a
    directory moved to where its link would be the 49th name" and "a directory moved to where its file would pass
    4,096 characters".
  - Identity. `workerd` gives an entry no identity, so a file and its hard link are two files to a rename: a rename of
    one onto the other removes the source's name, where Node leaves both. Case: the row "renameFile: file onto its
    hard link".
  - Link targets. `workerd` resolves a link's target when the link is made, by the text alone: a relative target from
    `/bundle`, and a `..` against the name before it. The environment makes no link itself. A link the Worker's own
    code made points where the runtime put it, and a rename copies that. Cases: the rows of a link with a relative
    target or a `..` in it, with `workerd`'s answers in `tests/workers/env-matrix.workerd.json`.
  - Permissions. `workerd` keeps none: no directory is closed to writing but `/`, `/bundle` and `/dev`, where a write
    is refused as `permission_denied`. Cases: the rows "in a directory closed to writing"; `cases`, "is closed to
    writing".
  - Case and Unicode form. A name in another case, or in another Unicode normal form, is another entry, as on Linux.
    On macOS both are the same entry. Cases: the row "renameFile: fullDir into itself under its name in another case";
    `cases`, "a name in another Unicode form".

  Not measured. Nothing is claimed for these:

  - More than one device, but for the answers named above: a mount point inside a directory that is moved, and a
    destination that is itself a mount point.
  - A read-only file system, but for the answers named above.
  - A rename of the root directory onto a path that exists, itself included, but for the answers named above.
  - A file system other than APFS, the Linux container's overlay file system and `tmpfs`, and Windows.
  - A permission that no line above names: a file's own mode, an access control list, a directory that cannot be read,
    and a file flag or a sticky directory but for the two readings named above.
  - A file moved onto an entry whose path is within a fresh name's length of the system's limit for a path.
  - What a rename answers in a directory closed to writing for a source and a destination that the rows do not pair.
    The rows pair a file and a link to a file each with a file and with a missing path, and a full directory with an
    empty directory and with a missing path.
  - An entry that is no file, directory or link.
  - A change another process makes while a method runs.
  - Another version of Node or of `workerd`, and Cloudflare's deployed runtime.
- **Events go to a callback.** `eventLog` takes `onEvent(fn)` entries only, and the Worker sends the events
  wherever it keeps logs. The rest of the configuration, the run's stream, `run.stop()` and `run.kill()` are the
  server build's.
- **Size.** A Worker that only calls the package is under half a mebibyte gzipped as Wrangler builds it,
  unminified. `tests/workers/bundle.integration.test.ts` holds the measured figure (`MEASURED_BYTES`) and keeps the
  bundle under a budget a tenth above it, and never over half a mebibyte. Built from the packed packages by
  `wrangler deploy --dry-run` (Wrangler 4.124.0), a Worker of two routes was 2,774.08 KiB (471.81 KiB gzipped)
  unminified, and 1,278.36 KiB (312.23 KiB gzipped) with `--minify`.
- **Against the Workers limits**, measured 2026-10-13 in local `workerd` (Miniflare 5.20260815.0-alpha) on the
  minified Worker above, each call in a request of its own. Local `workerd` enforces none of these limits, and
  Cloudflare's deployed accounting was not measured.

  | Call | Isolate memory at its peak | CPU time | Subrequests |
  | ---- | -------------------------- | -------- | ----------- |
  | `run()`, a picture as a link | 8.3 MB | 0.04 s | 1 |
  | `run()`, a picture of 5,395,721 bytes as bytes | 50.0 MB | 0.04 to 0.09 s | 4, and the Worker's own read of the picture |
  | `image()` on a reference of 76,701 bytes, waited for 32 s, its 1.3 MB file read | 2.2 MB above what the isolate held when it began | 0.06 s | 13, and the Worker's own read of the reference |

  - Memory is V8's `Runtime.getHeapUsage`, read over `workerd`'s inspector every 50 ms: the JavaScript heap in
    use plus the buffers' backing stores. The isolate held 6.7 MB once loaded. A picture given as bytes costs
    about eight times its size while its turn runs: Pi holds it as base64, and the upload holds the bytes again.
    After three such calls one after another the isolate held 49.7 MB, and 10.9 MB after the call that followed:
    the memory is collected, not kept. A Worker near the limit passes pictures as links.
  - CPU time is the `workerd` process's own, from `ps`, with nothing asked of the inspector while the call ran;
    it counts the runtime's work beside the isolate's, so it is an upper bound. The inspector's CPU profile
    counts the wait for fal as script time in `workerd` and was not used.
  - Subrequests are the requests that reached Miniflare's outbound service. A job's count grows with its wait:
    a status read at once, then after waits doubling from 1 s to 10 s.
- **The key** comes from the Worker's binding and is passed in code, as on the server. A `FAL_KEY` or
  `OPENROUTER_API_KEY` binding, which a Worker also sees as `process.env`, is never read.

## Commands

Run from `packages/agent-pi/`. The core is built first (`pnpm build` in `packages/agent/`): this package compiles
against its `dist/`, and its tests load the core's sources and test helpers by path.

| Command              | What it does                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm quality:local` | Type-check, lint, format check, build, then the tests with coverage (90% floor) |
| `pnpm test`          | Unit, contract-replay, boundary and packed-tarball tests, with coverage, then the tests that run inside `workerd` (`vitest.workers.config.ts`) |
| `pnpm build`         | Compiles `src/` to `dist/`                                                      |
| `pnpm test:live`     | The live tier, `tests/live/`, on the machine's real login or key (`AGENT_LIVE=1`) |
| `pnpm test:record`   | The live tier, writing each contract case's recording (`AGENT_RECORD=1`)        |

`tests/contract/recordings/pi/` holds this harness's recordings and `tests/contract/docs-frames.json` its docs
frames; how they are written and scrubbed is the core's [Recordings](../agent/README.md#recordings).

Pi's live files take the fal key from the file `AGENT_LIVE_FAL_KEY_FILE` names (a `FAL_KEY=` line); only the test
helpers read it. They are paid: each case runs on the cheapest model that shows its feature.
