# @galanov-and-co/agent

Agents over Claude, Codex and Pi behind one generic core. A host creates an agent once, with its harnesses,
credentials, tools and event-log settings, then calls `run()`. The core routes the call to a model, falls back
until a harness acknowledges the start, retries a vendor's passing failure, logs every change as an event, and
streams the events, the text and a final `done` or `error`. `image()` is its counterpart for images: it starts one
job on fal's queue, with no session, and returns the job to read, wait for or cancel ([Media](#media)).

Design: `devkit/overview/agent.md` in the [gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus, and the
RFC and decisions it links.

**Requires Node >= 22.19.0**, the floor Pi's packages declare. The root entry, `dist/server.js`, is the server build;
a Cloudflare Worker gets the edge build, `dist/edge.js` ([At the edge](#at-the-edge)).

## What works

- `createAgent(config)`, with every configuration check: an unknown harness, an auth method the harness does not
  accept, a provider it cannot call, a second `builtin` entry, a tool listed twice, a `maxSteps` that is not a
  positive integer or `Infinity`. Each throws at once, naming what is known.
- `agent.run({ input, model, output, runId, tooling })`: routing by category or exact model, fallback until the
  harness acknowledges the start, the retry of a `transient` failure ([below](#sessions-and-tasks)), the
  process-wide skip of a spent subscription until it renews (for `LIMIT_COOLDOWN_MS`, an hour, when the
  vendor gives no reset time or one that does not parse), output validation
  against a JSON Schema, the step cap, and the event log, as a callback (`onEvent`) or a folder (`eventLogDir`,
  one `events.jsonl` per run). With `output`, the validated value is the `output` field of the final `done` event;
  an answer that fails the schema ends the run with an `invalid_output` error instead. The final `error` carries
  `resets` when that skip passed over a cell: of the top session, when the error is the top session's own; of any
  session of the run, on any other end (a stop, a kill, the step cap, an invalid `output`, a failed log write). It
  holds each of those skipped harnesses once, as `{ harness, until }`, `until` being the latest time it is skipped
  until.
- `models(categories?)`, exported beside `createAgent`: the read of the routing table for a host that picks a model
  itself. With no argument it returns every category of the table; with a list of names, those categories. Either
  way the result is a record keyed by category, each value `{ kind, cells }`: `kind` is `text` or `media`, and each
  cell an exact model with its priority, `{ harness, id, effort, priority }`, which `run({ model })` and
  `image({ model })` take as it is. The cells come in priority order from 0, and in the table's order within one
  priority; `run()` picks at random among cells of equal priority, so the order within one priority is not the
  order `run()` tries. Every category is a key in every build: one with no cell in this build, as every text
  category at the edge, has `cells: []`. A name that is no category throws, naming it and the ones that exist; an
  empty list gives an empty record. The result is made anew at each call and frozen throughout, and typed
  read-only: with no argument it is keyed by the exported `Category` type, so `models().hihg` does not compile, and
  with a list of category names by those names. With any other list of strings, a misspelt name among them, the
  call compiles and each key reads as possibly missing, which `noUncheckedIndexedAccess` makes an error to use
  unguarded. The cells are the build's, not an agent's: one may name a harness the agent did not declare, which
  `run()` refuses.

  ```typescript
  import { models } from '@galanov-and-co/agent';
  const [translator] = models(['implementation']).implementation.cells; // codex gpt-5.6-luna, at priority 0
  if (translator) agent.run({ input: 'Translate the keys', model: translator });
  ```

- Our tools (`defineTool`), with argument coercion and validation, and the harness's built-in tools at a level
  (`builtin('read')`, `builtin('all')`).
- Sessions and tasks (`sessionTools`, `taskTools`), messages between sessions, continuing a run from its log, and
  `run.stop()` / `run.kill()`, each below.
- The Claude harness, `claude`, and the Codex harness, `codex`, each on a subscription login ([Claude](#claude),
  [Codex](#codex)), and the Pi harness, `pi`, on a fal key passed in code ([Pi](#pi)).
- `agent.image({ input, model, signal })`, which returns a job, `agent.image.get(id)`, and `imageTools`, on the same
  fal key ([Media](#media)).
- `@galanov-and-co/agent/testing`, for a host's own tests ([Testing](#testing)).

A run whose `run.started` reached the disk keeps its id in that directory, even when `run()` then threw a write
error.

## Claude

`harnesses: { claude: { auth: 'subscription' } }` runs sessions on the Claude Agent SDK and the Claude Code CLI it
starts, logged in on the machine (`claude login`). Node and the Claude Code binary must be present.

- **Subscription only.** Before the first prompt each session reads the CLI's account and requires the first-party
  backend with a subscription type and no API key or token source; any other login ends the attempt `auth` before
  the CLI acknowledges it. The CLI's child process
  gets only an allowlist of the host's environment plus `CLAUDE_CONFIG_DIR`, so an `ANTHROPIC_API_KEY` or token in
  the host's environment never reaches it.
- **What each level gives:**

  | `tooling` | Built-in tools                                                            | Settings and MCP servers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
  | --------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `none`    | none, and our short system prompt                                         | ours only; none of the user's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
  | `builtin` | `read`: `Read`, `Grep`, `Glob`; `all`: those plus `Bash`, `Write`, `Edit` | ours only; none of the user's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
  | `full`    | as `builtin`                                                              | plus the agent's `mcp` servers; with `workspace: true`, also `Skill` (when the agent has a `builtin` entry), the user's, project's and local settings, `CLAUDE.md`, and the servers they configure, each allowed without a prompt; MCP tools from other sources are denied, unless an allow rule admits the tool (user or local settings, or project settings once the user has trusted the cwd or its git root) or a `PreToolUse` hook in user, project or local settings answers allow, trusted or not. A project `permissions.defaultMode: "bypassPermissions"` does not get past the denial, and the built-ins stay fixed by the level. So `workspace: true` trusts the workspace's config: set it only for a workspace you trust |

  Every other tool is denied without a prompt. Claude's own subagents are off.

- **No background work.** The CLI runs with `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, in its environment and in the
  settings the adapter passes, which win over the user's, project's and local settings. Its Bash then takes no
  `run_in_background`, and a turn waits for its commands: a session counts its turns, and a backgrounded command would
  let the run end `done` and then be killed at close, its work lost. Managed (policy) settings still win over it.
  A process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`.
- **Session ids.** A session's id is the CLI's `session_id`, from the first `system`/`init` message of its start;
  that message is the acknowledgement. A resumed session keeps its id.
- **Messages and resume.** A message to a Claude session goes in mid-turn; a session gone between turns resumes its
  transcript.
- **Structured output.** The CLI checks `output`'s schema itself and retries until the answer passes, ending
  `invalid_output` when it cannot; the core checks the final answer again.
- **Pictures.** An image part given as bytes goes inline, as base64; one given as an `https:` `URL` goes as a URL
  source, which Anthropic fetches. A part that names `detail` is refused: the session fails `invalid`,
  `sent: false`, and nothing is started, since the SDK has no field for it ([Pictures](#pictures)).
- **Cost** is Claude's own estimate (`source: 'estimated'`), also on a subscription.
- **Transcripts.** Every session keeps its transcript while the run lives, so a retry or a wake can resume it. Without
  `eventLogDir`, the run's end removes `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<cwd>/<sessionId>.jsonl` and the
  `<sessionId>/` directory of oversized tool results beside it, for every session id the run acknowledged; a session's
  `close()` removes nothing. A process killed before the run ends leaves them behind.

## Codex

`harnesses: { codex: { auth: 'subscription' } }` runs each session on its own `codex app-server` process, logged in
on the machine with ChatGPT (`codex login`). Node is required; the binary comes with the package.

- **The binary is the dependency's.** `@openai/codex` is pinned exactly, and the adapter spawns the binary of its
  platform package (`@openai/codex-<platform>`) by its absolute path, never a `codex` from `PATH`. A platform with no
  package ends the session's start with an error naming the package.
- **Subscription only.** The app-server starts with `forced_login_method="chatgpt"`, and before the thread each
  session reads the account and requires a ChatGPT login; any other ends the attempt `auth`. The child process gets
  only an allowlist of the host's environment plus `CODEX_HOME` (a session's own `childEnv` value for it wins), so an
  `OPENAI_API_KEY` or `CODEX_ACCESS_TOKEN` in the host's environment never reaches it.
- **The model is checked first.** An id the vendor's model list does not hold, or an effort the model does not
  support, ends the attempt `invalid` before a thread starts.
- **What each level gives:**

  | `tooling` | Built-in tools                                                                                                                                                  | Settings and MCP servers                                                                                                                                                                                                                                                                                                 |
  | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `none`    | none: no shell and no environment, and our short system prompt                                                                                                  | ours only; the user's and project's servers are disabled by name                                                                                                                                                                                                                                                         |
  | `builtin` | `read` and `all` both: `exec_command`, `write_stdin`, `apply_patch`, `view_image`; `read` runs them in a read-only sandbox, `all` in one that can write the cwd | ours only, as at `none`                                                                                                                                                                                                                                                                                                  |
  | `full`    | as `builtin`                                                                                                                                                    | plus the agent's `mcp` servers; with `workspace: true`, also the user's and project's servers, hooks and `AGENTS.md`. With no `builtin` entry the thread has no environment, so `AGENTS.md` is not sent; the declaration lists this as a known gap. An elicitation from a server not enabled for the session is declined |

  Codex wraps every tool, ours included, in its own `exec` and `wait` tools; that pair is always there. Codex's
  subagents, web search, plugins, apps and image generation are off at every level, and a request to run a command
  or edit a file outside the sandbox is declined.

- **Commands on Linux need user namespaces.** Codex runs each command under bubblewrap, which needs unprivileged
  user namespaces. Under Docker's default seccomp profile, every command at `read` or `all` exits 1 with "bwrap: No
  permissions to create a new namespace".
- **Background work ends with the turn.** A command the model leaves running past its call's wait would outlive the
  turn, and no thread or user setting turns that off on the pinned version. So when a turn ends, the adapter has the
  app-server clean the thread's background terminals before it reports the end. A clean unanswered within 5 s
  ends the turn anyway. If the app-server exits during the clean, a failed turn's own error wins. A completed turn
  ends with no next turn, then the exit is reported `transient`: the vendor going away while idle, so the session
  stays idle and its next message resumes it. A message accepted as a steer in that turn and not yet answered is
  dropped with it: no turn answers it, and the run may end `done`. The plugin sync is refused: each app-server starts
  with `-c features.plugins=false`, which no `config.toml` overrides. With plugins on, it cloned the vendor's plugin
  repository into `CODEX_HOME/.tmp` at startup, from a `git` process that outlived it. The shell snapshot is refused
  too, with `-c features.shell_snapshot=false` and in the thread's own `features` table, which replaces the
  process's: on by default, it ran a `zsh -lc` that sourced the user's `.zshrc` and could outlive the app-server.
  Commands still run without it.
- **Session ids.** A session's id is the thread id of the `thread/start` answer, which is the acknowledgement. A
  resumed session acknowledges with the id the `thread/resume` answer names, and the core fails one that differs.
- **Messages.** A message during a turn is a steer on that turn; one the turn ended before answering is sent again
  as the next turn. Between turns, a message is the input of the session's next turn, on the same thread.
- **Structured output.** Every turn of a session with `output` carries the schema, and the vendor constrains the
  answer to it; the core checks the final answer again. The vendor requires `additionalProperties: false` on every
  object in the schema. It refuses the turn otherwise, which ends the attempt `invalid` with the vendor's message.
- **Stopping.** An interrupt kills the app-server unless, within 5 s, the turn ends and its background clean
  settles; a `close()` it has not exited from within 5 s kills it too. An app-server that exits during a turn ends
  it `transient`, which the core retries.
- **Pictures.** An image part given as bytes goes inline, as a data URL; one given as an `https:` `URL` goes as that
  URL. A part that names `detail` is refused: the session fails `invalid`, `sent: false`, and no app-server is
  started, since the turn's image input has no field for it ([Pictures](#pictures)).
- **Cost** is unknown (`source: 'unknown'`); token usage is the vendor's.
- **Transcripts.** Every thread keeps its rollout while the run lives, so a retry or a wake can resume it. Without
  `eventLogDir`, the run's end removes each rollout file the thread answers named, once checked to be a `.jsonl` file
  under `<CODEX_HOME>/sessions/` named for the thread. A process killed before the run ends leaves them behind.

## Pi

`harnesses: { pi: { auth: { provider: 'fal', apiKey } } }` runs each session in the host's own process, on
`@earendil-works/pi-ai` and `@earendil-works/pi-durable`, and sends its model requests to fal's OpenRouter endpoint
(`https://fal.run/openrouter/router/openai/v1`). There is no vendor process and no login.

- **The key is passed in code, and only there.** The package reads no credential from the environment: a fal,
  OpenRouter or OpenAI key in the host's environment is never used, and `createAgent` throws when `apiKey` is
  missing or empty. The key reaches a request as `Authorization: Key <key>` and nothing else: no transcript, log
  event or setting holds it. Pi's subscription logins are not used, and the package's bundle holds none of Pi's OAuth code
  (`tests/boundary/pi-imports.unit.test.ts`).
- **A run names Pi's model exactly:** `model: { harness: 'pi', id: 'openai/gpt-5-nano', effort: 'low' }`, with any
  model id fal's endpoint serves. No text category resolves to Pi; the one media category, `image-high`, is a Pi
  cell, which `image()` sends to fal's media adapter on the same key ([Media](#media)).
- <a id="pictures"></a>**Pictures.** An image part of `input` is a picture as bytes,
  `{ type: 'image', mediaType, data: Uint8Array }`, or as a link, `{ type: 'image', data: new URL('https://…') }`.
  `run()` refuses a link of any other scheme as `invalid`, before anything is logged or sent, and no error quotes a
  link.
  - **Bytes** are uploaded to fal's storage and signed, by the flow a media job's reference takes
    ([A reference given as bytes](#media)): a private upload, then a link signed for `mediaUploadReuseS` (1 h), which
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
    or cost is left.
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
  ([below](#sessions-and-tasks)). A cut stream is a response whose connection closed mid-answer: the request was
  sent and may be billed, and the retry sends the turn again, so the answer's first part may be paid for twice. A
  request whose response has not started within 300 s is ended as `transient` too ("the model request got no
  first byte in 300 s") and retried the same way; the bound is on the wait for the response's status, twice the
  longest measured (148 s for a picture of 5.4 MB, its upload included), and a response that started is read for
  as long as it takes. A 401 or 403
  is `auth`, a 400 `invalid`, a 429 `limit`, a content-policy body `refusal`. Pi reports a failed request as one
  string, so no Pi error carries a reset time or a retry delay. A turn fails on what its run ended with: a context
  overflow Pi recovers from by compacting the conversation and asking again ends the turn with the answer, the
  summary call's tokens and cost in it.
- **Cost.** Every request that left for fal carries a figure, a failed one and a retried one included, each in the
  turn that made it, a compaction's summary call too:
  - `source: 'reported'` is fal's own figure: the `usage.cost` its stream states beside the token counts, in USD,
    taken as stated. A turn is `reported` when every request in it was.
  - `source: 'estimated'` is the package's figure, where fal's stream stated none: the tokens fal counted, at the
    prices of `src/providers/fal/prices.ts`, cache reads and cache writes at their own rates. A request that failed
    before fal counted any token (a cut stream, an error status) is estimated from the input tokens of the request
    as the package built it, its output taken as zero: the characters of its messages, tools and response format
    at four a token, and each picture given as bytes at one token per 750 pixels. That count is the package's own
    and no tokenizer's.
  - `source: 'unknown'`, with no `usd` and never 0, where neither can be had: a model the price file does not
    hold, cache tokens it has no rate for, or a failed request carrying a picture given as a link, whose size the
    package cannot read. A turn with one such request is `unknown`.

  A request that never left (a refused connection, an upload that failed) has no cost. A turn an error cut off
  logs the tokens and cost counted up to the cut, and so does a stopped turn; a killed turn logs none
  ([Stopping](#sessions-and-tasks)). A run's `done.cost` is the sum of its turns, retried ones included:
  `reported` when every turn is and no job adds to it, `unknown` when one turn or job is, else `estimated`. The
  final `error` event of a failed run carries no total: its turns' costs are in the log's `turn.finished` events.
  - **The price file** holds USD per million tokens for `openai/gpt-5-nano` and `openai/gpt-5.6-sol`, each with
    its source and the date it was read. fal publishes no per-token price for a model behind this endpoint, so
    each rate is worked out from the figures fal's own responses stated, and is not Pi's catalog price: for
    `openai/gpt-5.6-sol` fal charges twice it. A model a host uses and the file lacks is `unknown` until its
    rates are added there.
  - **What to reserve.** One call sends up to four requests, each possibly paid: the first and three retries
    ([The retry](#sessions-and-tasks)). A host that guards spend reserves for all four.
- **Stop and kill.** Both abort the conversation. `stop()` waits for it to settle; `kill()` ends the session at
  once. Pi is closed when the last open session of a run closes. If that close fails, the log carries one
  `session.closeFailed` for that session; a session started after it, a retry's included, and the run's end go on
  unaffected. On Node, a Pi model request still waiting for its reply when the run stops is held, and keeps the host
  process up for up to 10 s ([Every request ends](#every-request-ends)).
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

## At the edge

A Cloudflare Worker runs the edge build: Pi on a fal key, fal's media adapter on that key ([Media](#media)), and
nothing else.

```typescript
import { builtin, createAgent, onEvent } from '@galanov-and-co/agent';

export default {
  async fetch(request: Request, env: { FAL_API_KEY: string }): Promise<Response> {
    const agent = createAgent({
      harnesses: { pi: { auth: { provider: 'fal', apiKey: env.FAL_API_KEY } } },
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
    (`tests/unit/routing-table.unit.test.ts`).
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
    `tests/workers/runtime-names.workerd.json` to the runtime; `tests/unit/runtime-names.unit.test.ts`, "an entry the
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
  bundle under a budget a tenth above it, and never over half a mebibyte.
- **The key** comes from the Worker's binding and is passed in code, as on the server. A `FAL_KEY` or
  `OPENROUTER_API_KEY` binding, which a Worker also sees as `process.env`, is never read.

## Media

`agent.image()` starts one image job on fal's queue, with no session, tools or agent loop, as a pipeline's "draw
this page" step makes it. It resolves the moment fal accepted the job, with the job: read it, wait for it, cancel
it, or find it again by its id, in this process or another. It needs a declared harness whose provider serves
images, which is `pi` on a fal key, and uses that key.

```typescript
import { readFileSync } from 'node:fs';
import { createAgent } from '@galanov-and-co/agent';

const agent = createAgent({ harnesses: { pi: { auth: { provider: 'fal', apiKey } } } });

const job = await agent.image({
  input: { prompt: 'The same hill at dusk', images: [readFileSync('hill.png')], size: 'square' },
  model: 'image-high',
});
// Keep job.id: agent.image.get(job.id) finds the job again, in any process.
const state = await job.wait();
if (state.status === 'finished') {
  const [file] = state.files;
  if (file) console.log(file.type, (await file.bytes()).length, state.cost);
} else if (state.status === 'failed') {
  console.error(state.error.kind, state.error.message);
} // in_progress: still running after the wait's timeout; wait again later
```

- **The job** (`ImageJob`, a `Job<ImageFile>`) has an `id`, its `kind`, and `meta`: `provider`, `endpoint`,
  `providerJobId`, `category` when one was asked for, and `submittedAt`. It has three calls:
  - `status()` reads the job once. It resolves `in_progress`; `finished`, with `files` and `cost`; or `failed`, with
    `error` and `cost`. A read that fails, gets no reply or is ended by its signal rejects, and the job stays in
    progress.
  - `wait({ timeoutMs, signal })` reads until the job is final: at once, then after `mediaPollMs` (1 s), doubling
    to `mediaPollMaxMs` (10 s). A failed read does not end it. At `timeoutMs` (default `mediaWaitMs`, 15 minutes)
    it resolves `in_progress`, with `lastError` when a read failed; it rejects only on its signal.
  - `cancel()` sends one cancel request ([below](#cancel)).

  A finished job's `files` are `ImageFile`s: `url`; `type`, as fal returned it, since the package converts
  nothing; `width` and `height` where fal names them; and `bytes()`, which downloads the file.
- **The id** is `<kind>.<provider>.<submitted, base36 seconds>.<version>.<payload>`, at most `mediaJobIdChars` (512)
  characters. The payload holds what the provider needs to read the job: for fal, the endpoint and the job's URL on
  the queue, never a key or a reference. `agent.image.get(id)` is synchronous and sends nothing. It returns the job
  for an id, read on the key of the agent's declared harness for that provider, and throws `invalid` for a string
  that is no job id, for an id of another kind, and for a provider the agent has no harness for. Its
  `meta.submittedAt` has the id's whole seconds.
- **Input** is generic: a `prompt`; reference `images`, each bytes or an `https:` `URL`; and a `size`, either a name
  the endpoint knows or `{ width, height }`. The fal adapter maps them to the endpoint's fields (`prompt`,
  `image_urls`, `image_size`) and the cell's effort to `quality`. It sends no `num_images`, since fal's default is
  one file. A reference given as bytes is checked by its first bytes (PNG, JPEG, WebP or GIF). A request missing a
  field the endpoint requires, or carrying more than 16 images, is refused `invalid` before anything is sent. The
  `signal` option ends an upload, or the call before its submit is sent, never a submit in flight.
- **A reference given as bytes** reaches fal as a signed link to a private upload:
  - an `initiate` (`POST https://rest.fal.ai/storage/upload/initiate`). Its `X-Fal-Object-Lifecycle-Preference`
    header asks for `initial_acl: { default: "forbid" }` and a lifetime of `mediaUploadLifetimeS` (24 h);
  - one `PUT` of the bytes to the address the initiate answers, with no key, within `mediaUploadMs` (5 minutes);
  - for each submit, a sign request (`POST https://api.fal.ai/v1/storage/files/sign`) for a link that lasts
    `mediaUploadReuseS` (1 h). The submit carries that signed link, never the file's bare link. A call with several
    references makes every upload before its first sign, so no link ages while a later upload runs.

  **The host's fal key needs the scope `assets:read`** for the sign request. With a key that lacks it, fal refuses
  the sign (403) and no submit is sent. The agent keeps its uploads: calls on the same bytes share one upload,
  whether it is in flight or made, while it has `mediaUploadReuseS` of its lifetime left. A signed link outlives the
  time it asks for: one asked for 120 s was still read at 182 s and refused at 301 s. A reference given as a link
  passes as it is, and no error, id or `meta` quotes it. A link fal cannot read fails the job `invalid`.
- **Model** is required: a media category, or an exact `{ harness: 'pi', id, effort }`, sent as it is. The routing
  table holds one media category, `image-high` (`openai/gpt-image-2.5/sunburst/edit` at quality `high`). A text
  category is refused (`use run()`), and `run()` refuses a media one. A job moves to the next cell only before fal
  accepted it, and only where fal answered the submit and a text attempt would move on.
- **`sent: false`.** A failed `image()` carries `sent: false` only when the package knows that no submit left:
  - the call was refused before any request;
  - an upload or a sign failed;
  - the submit's connection failed with `ENOTFOUND`, `EAI_AGAIN` or `ECONNREFUSED`, at any depth of its cause.

  Any other failed submit may have been accepted, and billed, and carries no `sent`. In `workerd` a failed
  connection names no cause, so a failed submit there carries no `sent`.
- **Requests.** The adapter calls fal with `fetch`, looked up at each call, and imports no client.
  - Every request carries `x-app-fal-disable-fallback: 1`, so fal serves the job on no other model than the one
    asked.
  - Each request to fal's API (`queue.fal.run`, `rest.fal.ai` and `api.fal.ai`) carries `Authorization: Key <key>`
    and `Accept: application/json`, and a `POST` also carries `Content-Type: application/json`. The upload's `PUT`
    and a download carry no key, and a redirect is not followed with the key.
  - The submit is one `POST` to `https://queue.fal.run/<endpoint>`, never retried, since a second submit could be a
    second bill.
  - A read is a status read and, once fal says `COMPLETED`, a result read, at the URLs the submit returned, which
    must be on `queue.fal.run`.

  A status read answered with fal's error body, or 404 `{"status":"NOT_FOUND"}`, is followed by a result read,
  whose answer is the outcome. A result read answered with fal's error body ends the job `failed`. At either read,
  401, 403 and 429 fail that read only: 401 and 403 are `auth`, 429 is `limit`. A 422 maps by its first
  `detail[].type`: `content_policy_violation` and `no_media_generated` are `refusal`, the rest `invalid`; another
  4xx is `invalid`, and a 5xx `transient`. A reply without fal's error body fails the read. A 429 or 503 that fails
  a request carries fal's `Retry-After`, seconds or an HTTP date, as `retryAfterMs`; a job's next poll then waits
  the longer of that and its schedule's wait, the `Retry-After` at most `RETRY_AFTER_MAX_MS` (120 s). A status
  read's 503 with fal's error body goes on to the result read, so its `Retry-After` is not honoured.
- <a id="every-request-ends"></a>**Every request ends.** The upload's `PUT` is given up at `mediaUploadMs`. A download is given up `transient` when
  it goes `mediaFailMs` (60 s) without a byte, and is `invalid` when answered 404 or 410, since the provider no
  longer holds the file. Any other request with no reply in `mediaFailMs`, its body included, is given up, as one
  that failed at its connection. A request given up, or ended by its caller's signal, before its reply comes is
  held for that reply, whose body is then cancelled, for 10 s at most before it is reset: Node 26.9's `fetch` loses
  the reset of an HTTP/2 request still being sent, and the server's answer to it later ends the process. A held
  request keeps the host process alive until it ends, so a host that stops while a request has no reply stays up
  for up to those 10 s.
- **The age rule.** A job older than `mediaJobMaxAgeS` (24 h) closes `failed` when a read is answered, unless the
  answer is final or a 401, 403 or 429. A read answered 400 "Request is still in progress", with the job's own
  `request_id`, is not final: fal gives it after a cancel and then completes the job.
- <a id="cancel"></a>**Cancel.** `cancel()` sends one `PUT` to the job's cancel URL and resolves on fal's answer.
  The job stays in progress until fal's next final answer. fal answers 202, and a job already running may still
  complete and be billed. A cancel that took effect is answered 499 `client_cancelled` at the next read, which closes
  the job `failed`, `aborted`, with an `unknown` cost.
- **Outputs.** fal answers with a URL per file, which is `ImageFile.url`. That URL is public: anyone holding it can
  fetch the file, with no key, until fal deletes it.
- **Cost** is `estimated`: the units the job's result bills (`x-fal-billable-units`) times the endpoint's unit
  price. Each agent reads the price once per endpoint from fal's pricing API (`api.fal.ai/v1/models/pricing`). A
  4xx that carries fal's error body and the header is priced the same way, so a job a 4xx ended has a cost too; a
  job a 5xx ended has an `unknown` cost. 0 units cost 0 USD, with no price read. A reply the adapter cannot use,
  whatever its header, fails that read `unknown` and leaves the job in progress: a result with no `images`, an image
  URL that is not `https`, or a status fal does not document. `status()` rejects with that failure and `wait()`
  polls on, showing it as `lastError`, until a final answer or the age rule, which closes the job with an `unknown`
  cost. Without the header, or without a price in USD, the cost is `unknown`, never 0.
- **What is logged.** `image()` from code logs nothing and keeps no table, so the host keeps the id. In a run,
  `job.submitted` and `job.finished` carry the job's id and `meta`, and file paths in the run folder. No `job.*`
  event holds a reference link, an upload's or a signed link, or an output's URL.
- **Video** is designed and not built: `agent.video()` and `agent.video.get()` throw `invalid`, "video is not built".
  `devkit/how-to/add-a-media-kind.md` in the gco-wiki corpus has the steps a new media kind takes.

`imageTools` gives a session that decides itself the same jobs, as tools.

- **`image_create`** submits one job on `image-high` and answers its `job_id` at once. Each entry of its `images` is
  a reference: either the path of a file in the folder the session works in or in the run folder, or an `https:`
  link, passed to fal as it is. A path is read only when, with every link resolved, it is a regular file inside one
  of those folders and holds `mediaReferenceBytes` (16 MiB) at most. Any other path gets one answer,
  `<path> cannot be used as a reference`, whatever is or is not there, and no request is sent. A link given to a
  session reaches its model vendor and its transcript, and the run's log when a child's prompt carries it, in
  `session.created`, a message does, in `message.sent`, or a task's title or note does, in `task.*`. A host that
  must keep a link out of the log passes it to `image()` from code.
- **`job_list`, `job_read`, `job_wait` and `job_cancel`** work on the run's jobs. `job_list` lists them. `job_read`
  gives each job's status, the paths of a finished job's files in the run folder, its cost, and the error of a
  failed job or of the last failed read. `job_wait` waits until every job named is final, `timeoutMs` passes (default
  and cap `mediaWaitMs`) or the run stops, then answers as `job_read`. `job_cancel` sends each job named one cancel
  request. Each tool refuses an id outside the run's table, and each answer names the job's kind.
- **The run polls its jobs** in the background, on the schedule above, writes each finished job's files into the
  run folder, then logs `job.finished`. A file the provider no longer holds is never tried again, and its job's
  `job.finished` names it in `filesError`.
- **The run's end.** Every end first waits up to `mediaFailMs` for a submit in flight, so a job fal accepted is in
  the log. A done run then waits until every job is final and its files are kept, for `mediaWaitMs` at most; a
  `kill()` cuts that wait short, and a `stop({ timeoutMs })` cuts it once its `timeoutMs` passes. The run still ends
  `done`: its `done` names the jobs still open in `openJobs`, and those whose files are not kept in `pendingFiles`.
  Neither `stop()` nor `kill()` cancels a job: a run stopped before its work is done ends `aborted` with its jobs
  open.
- **Continuing.** A continue (`run({ runId, input, model })`) rebuilds the table from the log: a finished job as it
  ended, and an open one polled again, so `job_wait` collects it. A continue is refused when the agent reaches no
  provider for a logged job.
- **Cost.** A job's cost is in the run's totals, a failed job's too. An open job, or one whose cost is `unknown`,
  makes the run's cost `unknown`.

The entry and its doc comment are in `src/tools/presets.ts`.

### Measured live

Each scenario ran against real fal on 2026-10-12 (UTC), from the packed package installed in a scratch host outside
every repository, on Node 26.5.0.

| Scenario | Result |
| -------- | ------ |
| Two `image()` calls at once on the same bytes | One initiate, one `PUT`, two signs, two submits |
| The upload's bare link, read with no key | 403 |
| `status()` of a running job; `wait({ timeoutMs: 1500 })` | `in_progress`; `in_progress` at 1.5 s |
| `wait()` and `bytes()` | `finished`, one `image/png` of 1,207,859 bytes, 0.0074 USD |
| `get(id)` in a second process, then `wait()` and `bytes()` | No request at `get`; `finished`, the same bytes |
| `get(id).wait({ timeoutMs: 8000 })` with a wrong key | `in_progress`, `lastError` `auth` ("fal answered 401: Authentication is required") |
| A link given as a reference (the job above's output) | One submit and no upload; `finished` |
| A link fal cannot read | `failed`, `invalid`, 422 `file_download_error`, 0 USD |
| A submit to a host name that does not resolve | `transient`, "the submit to fal could not connect", `sent: false` |
| A download whose stream holds after its first chunk | `transient` after 60.8 s, "the file's host sent no byte in 60 s" |
| Five cancel requests: `Job.cancel()` twice, the adapter's `cancel` twice (the `media-cancel` contract case, recorded and live), `job_cancel` once | 202 each time. Four jobs finished and were billed. The cancel that took effect was the recording run's `media-cancel`, sent at once through the adapter's `cancel`: fal answers that job's reads 499 `client_cancelled`, and `Job.status()` and `wait()` read it as `failed`, `aborted`, with an `unknown` cost; fal billed nothing |
| `imageTools` in a Claude run: `image_create`, `job_list`, `job_read`, `job_wait` (2 s), `job_cancel` | The session answered at 21 s; the done run's wait logged `job.finished` at 57 s, then `done` |
| `stop()`, and `kill()`, at `job.submitted`, each run then continued | Each ended `aborted` with no cancel sent; each continue's `job_wait` collected the job and logged its one `job.finished` |
| `createTestAgent()` from `./testing` | A job on `fake-media`, `in_progress`, no network |
| `video()` and `video.get()` | `invalid`, "video is not built" |
| In `workerd`: two jobs on the same bytes and one on a link, each read later by its id | The steps as on Node, the upload reused through Web Crypto's SHA-256; each job read with `status()` and `wait()` in a later request, and its PNG downloaded (`tests/live/edge-media.live.test.ts`) |

Not reproduced live, each with the test that covers it:

| Scenario | Covered by |
| -------- | ---------- |
| A move to the next cell | `tests/unit/jobs.unit.test.ts` |
| A fal 5xx | `tests/unit/fal-errors.unit.test.ts`, `tests/unit/fal-media.unit.test.ts` |
| The age rule | `tests/unit/jobs.unit.test.ts` |
| A file fal no longer holds, 404 or 410 | `tests/unit/fal-media.unit.test.ts` |
| The upload's bound | `tests/unit/fal-media.unit.test.ts` |
| A cancel that takes effect, on demand | `tests/unit/fal-media.unit.test.ts`, `tests/unit/fal-errors.unit.test.ts` |

The agent the edge build's `createAgent` returns has `image()` and `image.get()`, and the build exports
`imageTools`. A Worker keeps no log ([At the edge](#at-the-edge)), so a continue has nothing to collect. The host
keeps a job's id, and `get(id)` reads the job in any later request. In local `workerd` the runtime's `fetch` added
`cf-worker`, `host` and `content-length` to the adapter's headers. What a deployed Worker adds is as for Pi's
requests ([Pi](#pi)).

## Sessions and tasks

Every tool entry, with its doc comment, is in `src/tools/presets.ts`.

- **Session ids are the harness's.** A session exists once its harness acknowledges the start, and its id is the
  one the harness gave it (Claude's `session_id`, Codex's thread id, Pi's conversation id); the package mints none. Before that nothing is created and no
  `session.created` is logged.
- **`sessionTools`** let a session start a batch of child sessions at once, each on a category of the routing table
  and at most its creator's tooling, send messages to the run's sessions, and list and read them. `session_create`
  starts the batch's children in parallel and returns `{ sessions: [...] }` once each has been acknowledged or left
  with no cell, entry N answering item N: `{ session_id }`, or `{ error }` for an item left with no cell or refused;
  it is a tool error only when no item was acknowledged. A child's finished turn, its text or its error, reaches its
  creator as a message.
- **Statuses:** `session_list` and `session_read` show `running` (active, a retry's delay included, with
  `note: "retrying n/3"`), `idle` (not active and not `error`) or `error` (with the error's sentence in `error`). A
  stopped session shows `idle`.
- **Error sentences:** a session's error is one fixed sentence per kind, built from the kind and its fields, never
  from the vendor's message, such as "Session <id> lost its harness's login; create a new session." The same
  sentence is the `error` field of `session_list` and `session_read`, the tool error of a message to that session,
  and the report a child in `error` sends its creator. A `session_create` item left with no cell gets one line
  naming each option tried: "No session was created; <harness> <model> <what happened>; …; create a new session."
- **The retry:** a `transient` failure (a server error, an overload, a lost connection, the vendor process dying) after
  the acknowledgement is retried on the same harness and model, resuming the session with the input `RETRY_NOTE`
  and any message queued meanwhile; before the acknowledgement, the last cell left gets the same retry. `RETRIES`
  (3) retries, after `RETRY_DELAYS_MS` (5 s, 20 s, 60 s) each scaled by up to `RETRY_JITTER` (±20%), or a vendor's
  `Retry-After` when longer, up to `RETRY_AFTER_MAX_MS` (120 s). All are exported constants, not agent options. A
  stop during a delay cancels it. Every other kind ends the session `error`.
- **Delivery:** a message goes in during the target's turn when the harness takes mid-turn input and accepts it;
  otherwise it is the input of the target's next turn, which the core starts once the target is idle, or of its
  retried start. A session in `error` takes no more messages: a message to it is a tool error with its sentence. A
  session whose harness went away between turns is resumed from its transcript on its cell by its next message; a
  failed resume makes it `error`, and the sender gets the sentence.
- **`taskTools`** let a session create, update, read and list tasks and add notes to them, with the statuses
  `todo`, `in_progress`, `blocked`, `done` and `cancelled`. Every update carries a note; `in_progress` makes the caller the
  task's holder; a task is not `done` while a child task is open; a batch is checked whole, so one refusal refuses
  it all.
- Every id is the run's own: one from another run is unknown.
- **The end:** the run ends `done` once no session is active and no message waits for a session that can take it,
  with the top session's last answer as its result. `maxSteps` counts every turn and delivered message across the sessions.

## The log, continuing and stopping

- **The log:** every change is one event, logged in order, to `onEvent` and to
  `eventLogDir(dir)`, which appends `<dir>/<runId>/events.jsonl`.
- **Continuing:** `run({ runId, input, model })` on an agent with `eventLogDir`, for a `runId` that already has a
  log there, continues that run. It replays the log, moves a damaged tail to `events.dropped-<n>.jsonl` and logs
  `run.recovered`, then wakes the top session with `input`, each holder of an `in_progress` task with a fixed note,
  and each session with undelivered messages, with them. A woken session resumes its transcript on the cell it ran
  on. A call of ours that was running when the process died is reported to its session as an unknown outcome. The
  continue is refused when the agent lacks a harness or tool the run used, or runs at another tooling level.
- **A top session that was never created:** when the log holds no `session.created`, no harness acknowledged the
  top session and there is no transcript; the continue starts it afresh with only the continue's `input`, on its
  `model`. The host passes the whole task again.
- **Stopping:** `run.stop({ timeoutMs })` interrupts every active session and aborts our handlers' signal, waits up
  to `timeoutMs` (default 30 s) for the harnesses to confirm, then kills what is left. `run.kill()` kills at once.
  Both resolve, never reject, once the run has ended; its final event is the last event of the run's stream. Each
  open turn is logged `aborted`, then `run.stopped` with `stopped` or `killed`, and the run ends
  `error{kind:'aborted'}`. A stopped turn logs what its harness had counted when it stopped: on Claude the tokens
  and the cost of the result its CLI answers the interrupt with, on Codex the tokens of the model calls completed
  before the interrupt and no cost, on Pi the tokens and the cost of the requests sent before the abort. A killed turn logs zero usage and an unknown cost on every harness: what it spent before the kill is not in
  the log. A stopped session shows `idle`, not `error`. A stop or kill called while the run is already ending, at
  the step cap or an error, cuts or joins that wait and keeps that end. A tool result that settles after its turn
  ended is dropped. A stopped run continues like any other.

## Status

The published package holds the core, the Claude harness and the Codex harness, each on a subscription login, the
Pi harness on a fal key, the edge build, media jobs (`image()`, `image.get()` and `imageTools`) on fal, and the
`./testing` export. Not built: video (`video()` and `video.get()` throw `invalid`), a media provider other than fal,
and continuing a run at the edge, which keeps no log. Each harness's and provider's contract cases run on recordings in CI and live, on the
machine's logins and the owner's fal key, before each release; a case the vendor cannot be made to produce is
replayed from a docs frame ([below](#recordings)).

## Recordings

`tests/contract/recordings/<harness>/<case>.json` holds each contract case's vendor frames, and `tests/fixtures/`
the probes' captures. Both are scrubbed when written (`tests/contract/scrub.ts`) of:

- keys, bearer and OAuth tokens, authorization and cookie headers, account and Codex installation ids, and emails;
- a vendor's encrypted reasoning (the `reasoning.encrypted` item fal's router returns and Pi echoes), replaced by
  `<encrypted>`: a ciphertext only the vendor reads, in which a secret scanner would read a key;
- the host Codex names as `serverName` beside an installation id, and any `hostname`, `computerName` or
  `machineName` field;
- home paths, which hold the user's name, the temporary directory, and any path under `/tmp` or `/private/tmp`,
  its slashes plain or JSON-escaped, that does not follow a letter or digit (so `/var/tmp` stays);
- the OS version in Codex's user agent, and the process id in a socket's name;
- the package's own version, which Codex's `initialize` request sends as `clientInfo.version`, as `<version>`, so a
  release changes no recording;
- the node that runs the tests and the package's root, as `<node>` and `<package>`, so a replay compares the echo
  MCP server's command on any checkout;
- at capture only, the Claude Code session id.

The recording machine's host name, with and without `.local`, and its user's account name are never rewritten: a
capture holding either as a word is refused, and the error names the class (`host` or `user`), never the value.
Re-record on a machine whose names match nothing recorded. A rewrite would corrupt the vendor's own values silently:
under the user `vscode`, every `"source": "vscode"` would become `<user>` and the replay would still pass. The names
are matched as words outside identifiers: a name joined to a letter, digit, `_` or `-`, or dotted to one, does not
count, so on a host named `echo` neither `mcp__echo__ping` nor `echo.js` refuses a capture. A name shorter than three
characters, or as common as `runner`, `root` or `localhost`, is skipped.

A capture with any residue left is not written. A test checks every committed recording and fixture for every
pattern above but the session id, so the machine running it cannot fail it; the node, package root and temporary
directory it checks are that machine's. The replay compares params scrubbed the same way.

For Pi, a recording holds each model request with the response fal gave it, or the connection failure it met, and
keeps no `Authorization` header at all; the replay passes a key of its own and checks every request carried it.
`tests/fixtures/pi-events/<case>.json` holds the events Pi reported in each live case, which the unit tests replay
through the adapter.

For fal's media provider, a recording holds each request of a case in order with fal's reply: the upload's
initiate and `PUT`, its sign request, the submit, the status and result reads, the cancel, the pricing read and the
output's download. It keeps no `Authorization` header, only whether the request carried one. Bytes are not kept:
the upload's `PUT` keeps its length and SHA-256, and an output keeps its length, the replay answering with a
one-pixel PNG. Every link fal handed out (the upload's address, the file, the signed link, an output) is replaced
by a placeholder under `https://v3.fal.media/files/recorded/`, the same link by the same placeholder throughout the
recording, so no signed link's token is kept. The replay double (`tests/contract/replay/fal.ts`) is a `fetch` that
fails the case on any request that is not the recording's next one by method, URL, body and every header; its keyed
hosts are `queue.fal.run`, `rest.fal.ai` and `api.fal.ai`. `tests/contract/fal.contract.test.ts` also holds, in
every recording, the upload private and kept for its lifetime, one upload of the reference's bytes, the sign request
naming the uploaded file, and the submit carrying the signed link and no `num_images`.

For Codex, a `config/read` answer keeps only its MCP server names, each replaced by a placeholder (`server-1`…) that
stays the same throughout the recording. `pnpm test` replays them.
`pnpm test:record tests/live/contract.<harness>.live.test.ts` rewrites them from live calls.

A case nothing can provoke on purpose, such as a spent subscription, is listed in
`tests/contract/by-design/<harness>.ts` and replays a docs frame: a recording with `source: 'docs'` and a `ref`
naming the vendor source it was built from, listed in `tests/contract/docs-frames.json`. Pi's `output-invalid` is
the exception: its frame is a live capture, so it is not in that list. When a live run meets that
vendor state, it saves the scrubbed frame to `tests/contract/captured/<harness>/<case>.json` (gitignored). To replace
the docs frame, move the capture over it, update its entry in `docs-frames.json`, and run `pnpm test`.

The frames still `source: 'docs'`, each with the live event that would replace it:

| Docs frame | Replaced when a live run meets |
| ---------- | ------------------------------ |
| `claude/error-limit.json`, `claude/error-limit-reset.json` | a spent Claude subscription, without and with a reset time |
| `claude/error-refusal.json` | a model refusal with no fallback |
| `claude/output-invalid.json` | a final answer that fails the output schema |
| `codex/error-limit.json`, `codex/error-limit-reset.json` | a spent Codex subscription, without and with a window at 100% |
| `codex/error-refusal.json` | a turn Codex ends on its policy |
| `codex/guard-api-key.json` | an app-server whose account is an API key, which the subscription guard refuses |
| `codex/output-invalid.json` | a final answer that fails the output schema |
| `codex/steer-refused.json` | a steer the app-server refuses |
| `codex/request-*.json` but `request-mcpServer-elicitation-request.json`, a live recording (nine files) | the app-server sending that server request |
| `pi/error-limit.json` | a 429 from fal's router |
| `pi/error-refusal.json` | a moderation refusal from fal's router |
| `fal/media-refusal.json` | a job fal's content checker refuses |

## Install

Under pnpm, three packages the Pi harness brings carry build scripts, and `pnpm install` ends
`ERR_PNPM_IGNORED_BUILDS` until the consumer rules on each: `@google/genai` and `protobufjs`, through `pi-ai`, and
`esbuild`, through `chord`. The package needs none of the scripts, so `false` is enough for each, in the consumer's
`pnpm-workspace.yaml`:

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

## Moving from 0.1.0

- **Node:** `engines.node` is `>=22.19.0`; 0.1.0 declared `>=22`.
- **pnpm:** the `allowBuilds` entries and the `overrides` of [Install](#install).
- **`Agent` has a required `image()` member.** A hand-written implementation of the exported `Agent` interface,
  such as a test double, adds it to compile.
- **A turn an error cut off** logs in its `turn.finished` the usage its harness reported, and the cost where it
  reported one, a retried turn included; 0.1.0 logged zero usage and an unknown cost. A host that sums a run's
  spend from the log counts them.
- **The event types are the ones 0.1.0 declared**, with two optional fields more, `done.openJobs` and
  `done.pendingFiles`, and the job events' fields as [Moving from 0.3.0](#moving-from-030) gives them.
  `job.submitted` and `job.finished`, each job's cost in the second, are logged where an `imageTools` call submits a
  job.
- **`resets`** on the final `error` names a harness once; 0.1.0 named it once per skipped cell.

## Moving from 0.3.0

- **`image()` returns a job.** It resolves with an `ImageJob` once fal accepted the job, where 0.3.0 returned a run to
  iterate. Read the job with `status()`, `wait()` and each file's `bytes()`, and keep its `id` to find it again with
  `image.get(id)` ([Media](#media)). A reference is bytes, uploaded and signed, or an `https:` `URL`; 0.3.0 sent
  bytes as data URIs.
- **`image({ runId })` and the media run go.** `image()` logs nothing, so the host keeps the job's id. A run is never
  `run.started{kind:'media'}`, and `done.files` is gone. `run({ runId })` refuses a log 0.3.0 wrote for a media run.
- **`generate_image` becomes `image_create`.** It answers the job's id at once instead of blocking until the job
  finished, and `imageTools` holds `job_list`, `job_read`, `job_wait` and `job_cancel` beside it. A prompt that names
  `generate_image` names a tool that no longer exists.
- **`stop()` no longer cancels.** Neither `stop()` nor `kill()` sends a cancel request: the run ends with its jobs
  open, for a continue or `get(id)` to collect. A continue now collects a job an `imageTools` call submitted.
- **The job events.** `job.submitted` is `{ jobId, meta, sessionId }`, without the queue URLs. `job.finished` is
  `{ jobId, status, files, cost, error, filesError }`, with `status` (`finished` or `failed`) in place of `outcome`.
- **`Agent` has `video` and `image.get`.** A hand-written implementation of the exported `Agent` interface, such as a
  test double, adds both to compile; `./testing` gives one built on the package's own core.
- **The fal key needs `assets:read`**, for the sign request of a reference given as bytes.
- **A picture in `run()`'s input is bytes or a link, and bytes are uploaded.** An image part takes an `https:` `URL`
  beside bytes, and an optional `detail`. On Pi, bytes are uploaded and sent as a signed link, where 0.3.0 put them
  inline in every request, so a Pi run with a picture as bytes needs `assets:read` and makes storage requests
  ([Pictures](#pictures)). A hand-written harness for the exported contracts reads `data` as bytes or a `URL`.
- **A cost may be `reported`.** `Cost.source` is `'reported' | 'estimated' | 'unknown'`: a Pi turn is `reported`
  at fal's own figure where 0.3.0 estimated it from Pi's catalog, and a host that switches on `source` adds the
  case. A Pi model outside the package's price file is `unknown` unless fal states its cost, where 0.3.0 priced
  every catalog model ([Cost](#pi)).
- **Every Pi request carries `x-app-fal-disable-fallback: 1`.**
- **A cut Pi stream is retried.** A response stream cut mid-answer ends its turn `transient`, where 0.3.0 ended the
  run `unknown` on the message `terminated`. The turn is then sent again, up to three times, each one possibly
  paid: a host that sent a cut call again itself now gets up to four requests for one call.
- **A Pi request that gets no response in 300 s is ended** as `transient` and retried; 0.3.0 set no bound of its
  own.
- **The Node build loads more when the package is imported.** Importing the package now loads pi-ai's completions
  module (`@earendil-works/pi-ai/api/openai-completions`) and the OpenAI SDK it uses, which 0.3.0 loaded at the first
  Pi request. In `workerd`, the deferred load let a request of a second Durable Object resume in the first one's I/O
  context, and that run never ended. The edge bundle's module set is unchanged.

## Testing

`@galanov-and-co/agent/testing` lets a host test its own code against the package's real core, with runs, routing,
jobs and the run's job table, on scripted answers, with no vendor and no network. It is the server build's.

```typescript
import { createTestAgent, oneShot } from '@galanov-and-co/agent/testing';

const { agent, media } = createTestAgent({ attempts: [oneShot('noted')] });
const job = await agent.image({ input: { prompt: 'a moon' }, model: 'image-high' });
// media.calls: the submit; job.status() resolves in_progress until the script says otherwise
```

- `createTestAgent({ attempts, media, config })` returns `{ agent, harness, media }`. The agent's one harness is the
  fake, `fake`, and its one media provider the fake, `fake-media`. Every category of the package's table names the
  same kind of row there, so `run({ model: 'review' })` and `image({ model: 'image-high' })` work as written; an
  exact model names the harness `fake`. `attempts` scripts each session the harness starts. `media` scripts each
  submit, poll, file fetch and cancel; by default every submit is accepted and every poll is in progress. `config`
  is what `createAgent` takes besides `harnesses`.
- The export also holds `TEST_KEY`, `testHarness`, `testTable`, `FakeHarness`, `fakeDeclaration`, the script helpers
  `answer`, `failsBeforeAck`, `oneShot` and `usage`, `FAKE_BYTES`, `createFakeMedia`, `fakeMediaProvider`,
  `finished`, `inProgress` and `AgentError`, with their types.

## Usage

The shape of a call:

```typescript
import { builtin, createAgent, defineTool, eventLogDir } from '@galanov-and-co/agent';

const agent = createAgent({
  harnesses: { claude: { auth: 'subscription' } },
  tools: [
    builtin('read'),
    defineTool({
      name: 'lookup',
      description: 'Looks up a word',
      input: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] },
      handler: (args) => `the meaning of ${JSON.stringify(args)}`,
    }),
  ],
  eventLog: [eventLogDir('/var/lib/my-host/runs')],
});

for await (const event of agent.run({ input: 'Summarise README.md', model: 'review' })) {
  if (event.type === 'text') process.stdout.write(event.delta);
  if (event.type === 'done' || event.type === 'error') console.log(event);
}
```

## Where to look

| File                                                      | What it holds                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `src/tools/presets.ts`                                    | Every ready-made tool entry: `builtin`, `defineTool`, `sessionTools`, `taskTools`, `imageTools`, each with its doc comment |
| `src/jobs.ts`, `src/run-jobs.ts`                          | A job, its id and `get(id)`; the run's job table and the `job_*` tools                                        |
| `src/providers/fal/media.ts`                              | fal's upload, sign, queue and download calls                                                                 |
| `src/testing.server.ts`                                   | The `./testing` export                                                                                       |
| `src/declarations/index.ts`                               | Every harness and provider declaration, the routing table and the fixed numbers                              |
| `tests/unit/__snapshots__/declarations.unit.test.ts.snap` | The readable overview of what each harness supports and how each category routes                             |
| `src/server.ts`                                           | The package entry: exactly what a host can import                                                            |
| `src/edge.ts`                                             | The entry a Worker resolves the package to: what the edge build exports                                     |

## Commands

Run from `packages/agent/`.

| Command              | What it does                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm quality:local` | Type-check, lint, format check, build, then the tests with coverage (90% floor) |
| `pnpm test`          | Unit, contract-replay and boundary tests, with coverage, then the tests that run inside `workerd` (`vitest.workers.config.ts`) |
| `pnpm build`         | Compiles `src/` to `dist/`                                                      |
| `pnpm lint:tsc`      | Type-checks the source and the tests                                            |
| `pnpm lint`          | ESLint, no warnings allowed                                                     |
| `pnpm format:write`  | Prettier over the package                                                       |
| `pnpm test:live`     | The live tier, `tests/live/`, on the machine's real logins (`AGENT_LIVE=1`)     |
| `pnpm test:record`   | The live tier, writing each contract case's recording (`AGENT_RECORD=1`)        |

Pi's and fal's live files take the fal key from the file `AGENT_LIVE_FAL_KEY_FILE` names (a `FAL_KEY=` line); only
the test helpers read it. They are paid: each case runs on the cheapest model that shows its feature, and each
media case is one image at the endpoint's lowest quality and smallest named size, but for the two cases that run
`image-high` as its row sets it, `fal L1` and `fal L6`.

A single test file runs with coverage off, since the thresholds would measure only the files it imports:

```bash
pnpm exec vitest run --config vitest.config.ts --coverage.enabled=false tests/unit/run.unit.test.ts
```
