# @galanov-and-co/llm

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
vendor) and prints its findings to stdout; it never logs or asserts on anything from a login
directory beyond file presence. The numbers a run produces feed
`devkit/planning/20260828-wiki-context-retrieval/decisions.md` D5 in the `gco-wiki` corpus — this
package's own tests never assert a specific vendor number, since a vendor cap is expected to move
independently of a release here.

## Install

Published to GitHub Packages under `@galanov-and-co/`, not the public npm registry. Add to
`.npmrc`:

```ini
@galanov-and-co:registry=https://npm.pkg.github.com
```

and authenticate with a classic PAT scoped `read:packages` (`PACKAGES_READ_TOKEN` in CI — see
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
// { model: 'gpt-5.6-luna', effort: 'max', priority: 0, provider: 'codex' }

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
model's context — so size it from what the tool can actually produce.

The `init` event's `vendorInit` (each vendor's raw session-start payload — Codex's
`ThreadStartResponse`/`ThreadResumeResponse`, Claude's `SDKSystemMessage` subset) is diagnostic
only, not part of this package's stable contract: its shape and presence track each vendor's own
session-start response and may change under this package without a semver-major.

## The category table

The runtime RFC §16 table, verbatim — the constant `models(category)` reads. A category with no
row is refused: the table is total, never open-ended.

| Category            | claude            | codex                    |
| -------------------- | ------------------ | ------------------------- |
| orchestration        | fable · high · 0   | astra · high · 0          |
| planning              | fable · high · 0   | astra · high · 0          |
| implementation        | opus · medium · 1  | gpt-5.6-luna · max · 0    |
| review                | opus · high · 0    | gpt-5.6-sol · high · 0    |
| max-intelligence      | fable · high · 0   | astra · high · 0          |
| high-intelligence     | opus · high · 0    | gpt-5.6-sol · high · 0    |
| medium-intelligence   | opus · medium · 0  | gpt-5.6-sol · medium · 0  |
| basic-intelligence    | opus · low · 1     | gpt-5.6-luna · max · 0    |
| retrieval             | opus · low · 1     | gpt-5.6-luna · max · 0    |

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
Node/HTTP-shaped errors (status `429` → `limit`; `401`/`403` → `fatal`; `5xx`/`ECONNRESET` →
`transient`); anything else — including a shape neither vendor sends today — falls back to
`transient`, so the caller's own retry budget (up to two more attempts, RFC §20), not this
function, bounds how long a genuinely bad but unrecognisable error keeps retrying.

Usage from either vendor normalises into one shape — `{ input, cached, output, model, usd? }` —
so every AI action in the portfolio reports the same fields. `input` means **uncached** input,
cache **writes** included; `cached` is cache **reads**, kept apart. On Claude that is
`input_tokens + cache_creation_input_tokens` and `cache_read_input_tokens`. On Codex, whose
`inputTokens` already includes the cached reads (the OpenAI convention, unlike Claude's), it is
`inputTokens - cachedInputTokens + cacheWriteInputTokens` and `cachedInputTokens` — Phase 2's
integration probes still need to confirm whether `inputTokens` already includes
`cacheWriteInputTokens` too, against the real binary. `usd` is left unset here — Codex's price
table belongs to the runtime's own `policy.yaml`, not this package.
