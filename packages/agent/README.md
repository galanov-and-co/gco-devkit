# @galanov-and-co/agent

Agents over Claude, Codex and Pi behind one generic core. Each harness is its own package, which holds its vendor's
code: `@galanov-and-co/agent-claude`, `@galanov-and-co/agent-codex` and `@galanov-and-co/agent-pi`. This package
holds none. A host creates an agent once, with the harnesses it installed,
credentials, tools and event-log settings, then calls `run()`. The core routes the call to a model, falls back
until a harness acknowledges the start, retries a vendor's passing failure, logs every change as an event, and
streams the events, the text and a final `done` or `error`. `image()` is its counterpart for images: it starts one
job on fal's queue, with no session, and returns the job to read, wait for or cancel ([Media](#media)).

Design: `devkit/overview/agent.md` in the [gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus.

**Requires Node >= 22.19.0.** The root entry, `dist/server.js`, is the server build;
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
  const [translator] = models(['implementation']).implementation.cells; // claude claude-opus-5-5, at priority 0
  if (translator) agent.run({ input: 'Translate the keys', model: translator });
  ```

- Our tools (`defineTool`), with argument coercion and validation, and the harness's built-in tools at a level
  (`builtin('read')`, `builtin('all')`).
- Sessions and tasks (`sessionTools`, `taskTools`), messages between sessions, continuing a run from its log, and
  `run.stop()` / `run.kill()`, each below.
- Each harness as its own package builds it: the Claude harness, `claude`, and the Codex harness, `codex`, each on a
  subscription login ([Claude](#claude), [Codex](#codex)), and the Pi harness, `pi`, on a fal key passed in code
  ([Pi](#pi)). `createAgent` takes each under its name and refuses one given as its auth alone, one passed under
  another harness's name, and one built for the other build.
- `agent.image({ input, model, signal })`, which returns a job, `agent.image.get(id)`, and `imageTools`, on the same
  fal key ([Media](#media)).
- `@galanov-and-co/agent/testing`, for a host's own tests ([Testing](#testing)).

A run whose `run.started` reached the disk keeps its id in that directory, even when `run()` then threw a write
error.

## Claude

`harnesses: { claude: claude({ auth: 'subscription' }) }`, with `claude` from `@galanov-and-co/agent-claude`, runs
sessions on the Claude Agent SDK and the Claude Code CLI it starts, logged in on the machine. The harness, what it
needs and what it does are that package's: [`@galanov-and-co/agent-claude`](../agent-claude/README.md).

## Codex

`harnesses: { codex: codex({ auth: 'subscription' }) }`, with `codex` from `@galanov-and-co/agent-codex`, runs each
session on its own `codex app-server` process, logged in on the machine with ChatGPT. The harness, what it needs and
what it does are that package's: [`@galanov-and-co/agent-codex`](../agent-codex/README.md).

## Pi

`harnesses: { pi: pi({ auth: { provider: 'fal', apiKey } }) }`, with `pi` from `@galanov-and-co/agent-pi`, runs each
session in the host's own process and sends its model requests to fal's OpenRouter endpoint. The harness, its cost
([Cost](#cost)), <a id="pictures"></a>how it sends a picture, the 300 s it waits for a response to start, and what
it does are that package's: [`@galanov-and-co/agent-pi`](../agent-pi/README.md).

## At the edge

A Cloudflare Worker gets the edge build, `dist/edge.js`: under the `workerd` condition the package's name resolves
to it, and it is also `@galanov-and-co/agent/edge`. It exports `builtin`, `createAgent`, `defineTool`, `imageTools`,
`models`, `onEvent`, `sessionTools` and `taskTools`, and no `eventLogDir`. It runs Pi on a fal key and fal's media
adapter on that key ([Media](#media)), and refuses Claude and Codex by name. It has no file system of its own: the
edge build of `@galanov-and-co/agent-pi` brings the one a run's folder is written on, and `createAgent` refuses a
config in which no harness brings one. The Worker, its files, its tools and what was measured in `workerd` are that
package's, with the memory, CPU time, subrequests and script size of a Worker that calls both:
[At the edge](../agent-pi/README.md#at-the-edge). The edge build runs in a Worker and does not run on Hermes.

## Media

`agent.image()` starts one image job on fal's queue, with no session, tools or agent loop, as a pipeline's "draw
this page" step makes it. It resolves the moment fal accepted the job, with the job: read it, wait for it, cancel
it, or find it again by its id, in this process or another. It needs a declared harness whose provider serves
images, which is `pi` on a fal key, and uses that key.

```typescript
import { readFileSync } from 'node:fs';
import { createAgent } from '@galanov-and-co/agent';
import { pi } from '@galanov-and-co/agent-pi';

const agent = createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey } }) } });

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
  401, 403 and 429 fail that read only: 401 and 403 are `auth`, 429 is `limit`. A 403 that
  says the account is locked until a top-up also carries `reason: 'account_needs_top_up'`, on the thrown error, on a
  failed job's `error`, on `lastError`, and on a run's `error` event, so a host tells it from a bad key. A 422 maps by its first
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
requests ([What fal receives](../agent-pi/README.md#what-the-harness-does)).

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

## Cost

Every turn and every job carries a `Cost`: `{ usd, source }`, or `{ source: 'unknown' }` with no `usd` and never 0.

| `source` | Whose figure | Where |
| -------- | ------------ | ----- |
| `reported` | The provider's own, taken as stated | A Pi request whose stream from fal states `usage.cost` |
| `estimated` | The package's, or the vendor CLI's | A Pi request fal stated no figure for, at the price file's rates; a Claude turn, at the CLI's own estimate; an image job, at fal's billable units times the endpoint's unit price ([Media](#media)) |
| `unknown` | Nobody's | A Codex turn; a Pi model the price file lacks, when fal states no figure; a killed turn; a job whose reply states no units, or whose endpoint has no price in USD |

- **A run's total** is `done.cost`, the sum of its turns and jobs, a failed or retried turn included: `reported`
  when every turn is and no job adds to it, `unknown` when one part is, else `estimated`. The final `error` event
  of a failed run carries no total: a host sums the `cost` of the log's `turn.finished` and `job.finished` events.
- **A turn that sent nothing.** A harness that knows no model request of a failed turn left marks the turn's error
  `sent: false` and names no cost. Its `turn.finished` logs an `unknown` cost beside that error, and the turn is no
  part of the total: a host that sums the log leaves it out the same way. Any other turn with an `unknown` cost
  makes the total `unknown`. A turn the host stopped is logged `aborted` with no error, so it carries no mark.
- **The price file** is `src/providers/fal/prices.ts`: USD per million tokens for each model it holds. fal's text
  endpoint is a proxy to OpenRouter and fal publishes no price per model, so each entry holds the rates OpenRouter
  lists for the model, with the page they were read from and the day. Where the `usage.cost` fal states for a model
  differs from them, the entry carries a correction: a factor, the day fal's figures were read, and the calls that
  show it. An estimate is the listed rate times the factor. The file holds `openai/gpt-5-nano`, with no correction,
  and `openai/gpt-5.6-sol`, whose listed rates are a discounted price fal does not pass on, so fal charges twice
  them. On 2026-10-13 its rates gave fal's stated figure to the last digit for every reply checked, cache writes
  and cache reads included for `openai/gpt-5.6-sol`.
  The cache-read rate of `openai/gpt-5-nano` is the listed one, which no reply of fal's has yet confirmed. The
  second set of rates OpenRouter lists for a prompt over a size it names (272,000 tokens for `openai/gpt-5.6-sol`)
  is not modelled: an estimate for such a prompt is not that set's price, and it may be under what fal charges for
  it. No call shows what fal charges there.
- **Its upkeep.** The file is read only where fal states no figure, so a stale rate changes no `reported` cost. It
  shows as a `reported` figure that the listed rate times the factor no longer reproduces, which a listed price
  that is a discounted one fal does not pass on also gives: read the model's rates again on its OpenRouter page,
  and solve the factor again from fal's replies, each with the day it was read. A model a host runs on Pi and the
  file lacks is `unknown` on any request fal states no figure for, a failed one above all: add its entry the same
  way. Image jobs are not priced there: `src/providers/fal/pricing.ts` reads fal's pricing API for each endpoint.
- What Pi counts for a request that failed, and what a host reserves for one call, are in
  [`@galanov-and-co/agent-pi`](../agent-pi/README.md#what-the-harness-does).

## Status

The published package holds the core, its edge build, media jobs (`image()`, `image.get()` and `imageTools`) on fal, and the
`./testing` export; the Claude and Codex harnesses, each on a subscription login, and the Pi harness on a fal key are
their own packages. Not built: video (`video()` and `video.get()` throw `invalid`), a media provider other than fal,
and continuing a run at the edge, which keeps no log. Each harness's and provider's contract cases run on recordings in CI and live, on the
machine's logins and the owner's fal key, before each release; a case the vendor cannot be made to produce is
replayed from a docs frame ([below](#recordings)).

## Recordings

`tests/contract/recordings/<harness>/<case>.json` holds each contract case's vendor frames, and `tests/fixtures/`
the probes' captures: each harness package's own under its own `tests/`, with its own `docs-frames.json` and
`by-design` file, and fal's here. The scrubber, the suite and the cases are this package's, and the harness
packages' tests load them by path. Both are scrubbed when written (`tests/contract/scrub.ts`) of:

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

Install the core and one package for each harness the host passes to `createAgent`:

```bash
pnpm add @galanov-and-co/agent @galanov-and-co/agent-pi      # Pi, on Node and in a Worker
pnpm add @galanov-and-co/agent @galanov-and-co/agent-claude  # Claude, on Node
pnpm add @galanov-and-co/agent @galanov-and-co/agent-codex   # Codex, on Node
```

The core holds no vendor package: each harness package holds its own, pinned at one exact version, and names the
core as a peer. A host that installs the core and `@galanov-and-co/agent-pi` installs nothing of Claude's or
Codex's. Media needs no harness package of its own: fal's adapter is the core's, on the key the agent was given.

From 1.1.0 the core's routing table names Codex models (`gpt-6.2-sol`, `gpt-6.2-astra`) that only
`@galanov-and-co/agent-codex` 1.1.0 or later, on Codex 0.169.0, lists. With an older `agent-codex` every Codex cell
fails its model check as `invalid`, which never falls back, so upgrade the two together. No peer range enforces it:
a peer on `agent-codex` here would install Codex with every core, since GitHub Packages drops a peer's `optional` flag
(gco-devkit#651), and break the line above.

`@galanov-and-co/agent-pi` brings three packages with build scripts, which pnpm asks the consumer to rule on, and
names the `overrides` that hold its tested set: [its Install](../agent-pi/README.md#install).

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

- **Each harness is its own package, passed in built.** Install `@galanov-and-co/agent-pi`,
  `@galanov-and-co/agent-claude` or `@galanov-and-co/agent-codex` for each harness in use, and pass what its factory
  returns under the same name: `harnesses: { pi: pi({ auth }) }` where 0.3.0 took `harnesses: { pi: { auth } }`. The
  names and the `auth` values are unchanged. A harness given as its auth alone does not type-check, and `createAgent`
  refuses it, naming the package that builds it. The core's own dependencies no longer hold the Claude Agent SDK,
  `@openai/codex` or Pi's packages. In a Worker, `pi` comes from the same name, which resolves to the package's edge
  build ([Install](#install)).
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
  every catalog model ([Cost](#cost)).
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
import { claude } from '@galanov-and-co/agent-claude';

const agent = createAgent({
  harnesses: { claude: claude({ auth: 'subscription' }) },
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
| `src/built.ts`                                            | A harness as its package built it, and what `createAgent` checks of one                                      |
| `src/harnesses/kit.ts`, `src/harnesses/kit.edge.ts`       | `./harness` and `./harness/edge`: what a harness package is written on                                       |

## Commands

Run from `packages/agent/`.

| Command              | What it does                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm quality:local` | Type-check, lint, format check, build, then the tests with coverage (90% floor) |
| `pnpm test`          | Unit, contract-replay and boundary tests, with coverage; the tests that run inside `workerd` are `@galanov-and-co/agent-pi`'s |
| `pnpm build`         | Compiles `src/` to `dist/`                                                      |
| `pnpm lint:tsc`      | Type-checks the source and the tests                                            |
| `pnpm lint:code`     | ESLint, no warnings allowed; check only                                         |
| `pnpm lint:fix`      | ESLint with `--fix`, for local auto-fixing                                      |
| `pnpm format:write`  | Prettier over the package                                                       |
| `pnpm test:live`     | The live tier, `tests/live/`, on the machine's real logins (`AGENT_LIVE=1`)     |
| `pnpm test:record`   | The live tier, writing each contract case's recording (`AGENT_RECORD=1`)        |

fal's live files here, and Pi's in its package, take the fal key from the file `AGENT_LIVE_FAL_KEY_FILE` names (a `FAL_KEY=` line); only
the test helpers read it. They are paid: each case runs on the cheapest model that shows its feature, and each
media case is one image at the endpoint's lowest quality and smallest named size, but for the two cases that run
`image-high` as its row sets it, `fal L1` and `fal L6`.

A single test file runs with coverage off, since the thresholds would measure only the files it imports:

```bash
pnpm exec vitest run --config vitest.config.ts --coverage.enabled=false tests/unit/run.unit.test.ts
```
