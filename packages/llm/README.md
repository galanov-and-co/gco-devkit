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

## Status

The vendor-neutral surface — types, the routing table, the effort map, error classification and
usage normalisation — needs no vendor binary and ships first. `prompt()` is a stub that throws
`no backend` until the two backends (Claude Agent SDK, Codex app-server), tool translation, bare
mode and resume land.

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
depends only on `e`, so the same error always classifies the same way. No vendor error shapes are
recognised yet — Phase 2 fills those in — so every error falls back to `transient`; it is the
caller's own retry budget (up to two more attempts, RFC §20), not this function, that bounds how
long a genuinely bad but unrecognisable error keeps retrying.

Usage from either vendor normalises into one shape — `{ input, cached, output, model, usd? }` —
so every AI action in the portfolio reports the same fields. `input` means **uncached** input,
cache **writes** included; `cached` is cache **reads**, kept apart. On Claude that is
`input_tokens + cache_creation_input_tokens` and `cache_read_input_tokens`. On Codex, whose
`inputTokens` already includes the cached reads (the OpenAI convention, unlike Claude's), it is
`inputTokens - cachedInputTokens + cacheWriteInputTokens` and `cachedInputTokens` — Phase 2's
integration probes still need to confirm whether `inputTokens` already includes
`cacheWriteInputTokens` too, against the real binary. `usd` is left unset here — Codex's price
table belongs to the runtime's own `policy.yaml`, not this package.
