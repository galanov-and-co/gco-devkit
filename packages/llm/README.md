# @galanov-and-co/llm

> **Deprecated.** Every new model call goes through
> [`@galanov-and-co/agent`](../agent/README.md); add no new dependency on this package. It is
> deprecated, not deleted: its published versions stay installable.

Vendor-neutral prompt I/O over the Claude Agent SDK and the Codex app-server. One shared package
does the vendor plumbing — nothing else — so the agent runtime's driver and the wiki server's
`ask` tool both sit on the same surface: a category routing table with one pure lookup, an
effort scale that maps onto both vendors, error classification and usage normalisation.

Design: `portfolio/planning/20260823-agent-runtime/rfc.md` §16 and §20, in the
[gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus. Execution plan:
`devkit/planning/20260828-wiki-context-retrieval/` (same corpus).

## Node-only

This is a **tooling library**, not a runtime library (`portfolio/rules/packages/shared-packages.md`
§1 in the `gco-wiki` corpus): it spawns vendor CLI binaries (`claude`, `codex`) from `PATH`, so it
depends on Node built-ins and never runs in a Cloudflare Worker or on Hermes.
**Requires Node >= 22.**

**Known residual:** `@anthropic-ai/claude-agent-sdk`'s own `package.json` declares `peerDependencies`
this package does not (`zod: ^4.0.0`, `@anthropic-ai/sdk: >=0.93.0`); the workspace currently resolves
`zod@3.25.76`, outside that range. Undeclared rather than fixed because `backends/claude.ts` never
imports `zod` itself (see that file's module doc comment) and bumping the workspace's shared `zod`
resolution is a cross-package change outside this phase's scope — see `src/backends/claude.ts`.

## Prerequisites

`prompt()` spawns the vendor's own CLI, so both must already be authenticated on the machine
running it:

- **Claude** — `claude` on `PATH`, logged in (`claude auth status` reports `loggedIn: true`).
  Probed against `claude` 2.1.237.
- **Codex** — `codex` on `PATH`, logged in (`codex login status`). Probed against `codex-cli`
  0.153.4.

Check `command -v codex` and `command -v claude` in the environment that starts the host process
(for example, the MCP client), since its `PATH` may differ from an interactive shell. A missing
executable ends `prompt()` with a `fatal` error event containing the spawn failure, rather than
leaving the stream waiting for a model response.

Nothing in this package reads or writes a login directory's credentials; it only spawns the CLI
and speaks its existing session. `tests/probes.integration.test.ts` (below) additionally asserts
that bare mode (`tooling.builtin: false`) creates no new file under `~/.claude/projects` or
`~/.codex/sessions` — presence/absence only, never file content.

## Probes

`tests/probes.integration.test.ts` carries the four integration probes phase-2-llm-backends.md
specifies — bare-mode isolation, the tool-result size ceiling per vendor (default and raised),
Codex `dynamicTools` vs. a real stdio MCP server, and whether a resumed conversation still calls
a re-passed tool. They are gated by `LLM_PROBE=1` and never run otherwise — `test:unit` never sees
them, and `test:integration` without the flag skips the whole file cleanly (`NoUnexpectedSkips`
allowlists exactly that skip, so a future *un*gated skip in the same file still fails the run).

Run once, both vendors logged in per Prerequisites above:

```bash
LLM_PROBE=1 pnpm test:integration
```

Each probe makes real, billed calls against `models('retrieval')` (the cheapest routed cell per
vendor) and prints its findings to stdout. Two rules hold for every probe, not just some of them:
nothing from a login directory is logged or asserted on beyond file presence, and **no model reply
is printed verbatim** — each leg logs a derived boolean, a reply length and at most a short excerpt
with paths and `$HOME` redacted. The second rule matters because an over-cap Claude result is
spilled to a file whose path the model can relay, and that path names the account. The numbers a
run produces feed
`devkit/planning/20260828-wiki-context-retrieval/decisions.md` D5 in the `gco-wiki` corpus — this
package's own tests never assert a specific vendor number, since a vendor cap is expected to move
independently of a release here.

## Install

Published to GitHub Packages under `@galanov-and-co/`, not the public npm registry. Add to
`.npmrc`:

```ini
@galanov-and-co:registry=https://npm.pkg.github.com
```

and authenticate with a classic PAT scoped `read:packages` (`GH__CI__PACKAGES_R_TOKEN` in CI — see
`devkit/how-to/read-github-packages-in-ci.md` in the `gco-wiki` corpus for the full transport
chain and debugging a 401/403):

```bash
echo "//npm.pkg.github.com/:_authToken=${GH_TOKEN}" >> ~/.npmrc
pnpm add @galanov-and-co/llm
```

## Usage

```ts
import { prompt, classifyError, models } from '@galanov-and-co/llm';

const [best] = models('retrieval'); // the lowest-priority cell, provider attached
// { model: 'gpt-5.6-luna', effort: 'medium', priority: 0, provider: 'codex' }

for await (const event of prompt({
  provider: best.provider,
  model: best.model,
  effort: best.effort,
  input: 'What changed in the last release?',
})) {
  if (event.kind === 'done') console.log(event.usage);
}
```

```ts
prompt({ provider, model, effort, input, tooling?, resumeId?, vendorOptions? }) → AsyncGenerator<TurnEvent>
classifyError(e) → { kind: 'transient' | 'limit' | 'fatal', until?: Date, cause }
models(category) → RoutedCell[]  // sorted by priority ascending, provider attached to each
```

### Big tool results

Each vendor caps what one tool result may return. Measured with these CLIs: a Claude in-process tool
is cut somewhere between 12,000 and 15,000 estimated tokens and the overflow is spilled to a file the
model never opens in bare mode, while Codex returned everything up to the largest size probed. A
caller whose tool can legitimately return more — a whole-document read, say — sets the ceiling it
needs and the package raises both vendors' knobs for that call:

```ts
prompt({ ...args, tooling: { builtin: false, tools: [read], maxResultTokens: 120_000 } });
```

Left unset, each vendor's default applies. Setting it is not free — the result still has to fit the
model's context — so size it from what the tool can actually produce. **Claude bounds it at
125,000**: its documented per-tool ceiling is 500,000 characters and this value is spent in
characters there (`anthropic/maxResultSizeChars`), so a higher one is refused with an error naming
the limit rather than silently exceeding it. Codex takes any value — no ceiling is documented and
the probes found no truncation at any size they tried.

#### `resultSizeMeta` — the same conversion, for a caller's own MCP server

`prompt({ tooling: { maxResultTokens } })` above raises the ceiling for tools *this package* wires
up. A caller that runs its own in-process MCP server (the wiki server's `tools/list`, say) needs the
identical `anthropic/maxResultSizeChars` fragment on its own tool listings and call results, without
restating the four-characters-per-token conversion or the 500,000-character bound itself — both live
in exactly one place, `resultSizeMeta`:

```ts
import { resultSizeMeta } from '@galanov-and-co/llm';

resultSizeMeta(100_000); // { 'anthropic/maxResultSizeChars': 400_000 }
resultSizeMeta(125_000); // { 'anthropic/maxResultSizeChars': 500_000 } — the last value honoured
resultSizeMeta(125_001); // throws: exceeds Claude's documented per-tool ceiling of 500000 characters
```

Same bound as `tooling.maxResultTokens`, same failure mode: it **throws**, never clamps, above
125,000 tokens — a clamped value would silently set a lower cap than the caller believes it asked
for, discoverable only by measuring a truncated result later. An error at the call that asked for
too much is the cheaper failure.

## The event stream

`prompt()` yields `init`, `text`, `tool_call`, `tool_result`, `question`, `compacted`, and then
exactly one of `done` (with usage) or `error` (with the classification). What each vendor actually
produces:

| Event | claude | codex |
| ---- | ---- | ---- |
| `tool_call` / `tool_result` | every tool the model calls | tools handed through `tooling.tools`; a built-in or `tooling.mcp` call yields `tool_call` only (the result is not on the wire as one) |
| `question` | not emitted — the SDK's question channel is a control request (`subtype: 'elicitation'`), answered by a callback rather than appearing in the message stream `query()` yields, and this package wires up no such callback | `item/tool/requestUserInput`, which this package then answers empty (nothing ever waits on a human) |
| `compacted` | `compact_boundary`, manual or automatic | a `contextCompaction` item |

`question` on Claude is the one declared kind no backend emits. It is kept in the union because the
runtime's driver maps it to `needs_human` (RFC §24) and a second vendor already produces it;
removing it would make adding it back a breaking change.

The `init` event's `vendorInit` (each vendor's raw session-start payload — Codex's
`ThreadStartResponse`/`ThreadResumeResponse`, Claude's `SDKSystemMessage` subset) and the `done`
event's `vendorUsage` (the vendor's own un-normalised usage block) are diagnostic only, not part of
this package's stable contract: their shape and presence track each vendor's own payloads and may
change under this package without a semver-major.

## The category table

The runtime RFC §16 table — the constant `models(category)` reads. A category with
no row is refused: the table is total, never open-ended.

| Category            | claude            | codex                    |
| -------------------- | ------------------ | ------------------------- |
| orchestration        | fable · high · 0   | gpt-6-astra · high · 0    |
| planning              | fable · high · 0   | gpt-6-astra · high · 0    |
| implementation        | opus · medium · 1  | gpt-5.6-luna · max · 0    |
| review                | opus · high · 0    | gpt-5.6-sol · high · 0    |
| max-intelligence      | fable · high · 0   | gpt-6-astra · high · 0    |
| high-intelligence     | opus · high · 0    | gpt-5.6-sol · high · 0    |
| medium-intelligence   | opus · medium · 0  | gpt-5.6-sol · medium · 0  |
| basic-intelligence    | opus · low · 1     | gpt-5.6-luna · max · 0    |
| retrieval             | haiku · high · 1   | gpt-5.6-luna · medium · 0 |

Each cell reads `model · effort · priority`. `models(category)` returns both vendors' cells for a
row sorted by priority ascending (lowest runs first); a tie is returned in table order (claude's
cell before codex's) — which tied cell actually runs is the caller's random pick, never this
package's. Model choice and priorities are static: changing them is a package release, never a
runtime decision.

## Effort

One five-name scale both vendors accept — `low | medium | high | xhigh | max` — mapped onto each
vendor's own option (Claude `--effort`, Codex `model_reasoning_effort`). Every name maps on both
vendors, including `xhigh`, which the table above does not use today.

## Errors and usage

`classifyError(e)` sorts a failed turn into `transient` (retry), `limit` (cool the account, with
`until` when the vendor names a reset time) or `fatal` (no retry). It is stateless — the result
depends only on `e`, so the same error always classifies the same way. It recognises Claude's own
vendor error codes (`rate_limit`/`overloaded` → `limit`; `authentication_failed`/
`oauth_org_not_allowed`/`invalid_request` → `fatal`), Codex's `CodexErrorInfo`
(`rateLimitExceeded`/`usageLimitExceeded` → `limit`; `unauthorized`/`badRequest` → `fatal`) and raw
Node/HTTP-shaped errors (`ENOENT` → `fatal`; status `429` → `limit`; `401`/`403` → `fatal`; `5xx`/`ECONNRESET` →
`transient`); anything else — including a shape neither vendor sends today — falls back to
`transient`, so the caller's own retry budget (up to two more attempts, RFC §20), not this
function, bounds how long a genuinely bad but unrecognisable error keeps retrying.

Usage from either vendor normalises into one shape — `{ input, cached, output, model, usd? }` —
so every AI action in the portfolio reports the same fields. `input` means **uncached** input,
cache **writes** included; `cached` is cache **reads**, kept apart. On Claude that is
`input_tokens + cache_creation_input_tokens` and `cache_read_input_tokens`. On Codex, whose
`inputTokens` already includes the cached reads (the OpenAI convention, unlike Claude's), it is
`inputTokens - cachedInputTokens + cacheWriteInputTokens` and `cachedInputTokens`. That last term is
measured dead: across eight probe turns against codex-cli 0.153.4 on a subscription,
`cacheWriteInputTokens` was `0` every time, including on a turn that plainly wrote cache — see
`src/usage.ts` for what that does and does not settle.

`model` and `usd` (gco-devkit#403): Claude's terminal `result` message carries no top-level `model`
field on either subtype (`SDKResultSuccess`/`SDKResultError`) — the two places a model name exists at
all are the earlier `system`/`init` message (`SDKSystemMessage.model`) and the terminal message's own
`modelUsage`, a per-model token breakdown keyed by model name. The Claude backend prefers
`modelUsage`'s key when it names exactly one model — it identifies the model that actually answered,
which can differ from what `init` announced after a refusal fallback (the SDK's own guidance:
"Prefer modelUsage for token/cost accounting") — falling back to the `init`-captured model when
`modelUsage` names zero or more than one (a Task subagent or sidechain ran a different model that
turn). Codex has no such ambiguity: its `thread/start`/`thread/resume` response
(`ThreadStartResponse.model`) is the app-server's own resolved model, read instead of echoing the
request back from `args`.

`usd` is populated only on Claude, from the terminal `result` message's own `total_cost_usd` — an
SDK-computed USD estimate, "not a billing statement" per its own doc comment, carried through
verbatim. **The two figures use different denominators**: `usage` (and therefore `Usage.input`/
`cached`/`output`) is main-agent-loop tokens only, while `total_cost_usd` covers the whole query
pipeline — Task subagents, sidechains, and internal calls such as compaction — so dividing `usd` by
`usage`'s token counts does not yield a meaningful $/token rate. Codex's app-server reports no cost
figure on the notifications this package already listens on (`thread/tokenUsage/updated`,
`turn/completed`); a per-thread estimate does exist behind a separate `account/usage/read` RPC this
package does not call (see `src/usage.ts`), so `usd` stays unset on Codex — documented absent rather
than invented. Codex's price table otherwise belongs to the runtime's own `policy.yaml`, not this
package.
