# @galanov-and-co/agent-claude

The Claude harness of [`@galanov-and-co/agent`](../agent/README.md): `claude({ auth: 'subscription' })` builds it, and
`createAgent` takes it under the name `claude`. It runs sessions on the Claude Agent SDK and the Claude Code CLI the
SDK starts, logged in on the machine (`claude login`).

**Requires Node >= 22.19.0 and the Claude Code binary.** The harness starts the CLI as a child process, so it runs on
Node only: it has no edge build, and the core's edge build refuses it by name.

## Install

```bash
pnpm add @galanov-and-co/agent @galanov-and-co/agent-claude
```

The package holds its vendor packages as its own dependencies, each pinned at one exact version, and names the core
as a peer: install the two side by side. The core holds no vendor package, so a host installs only the harnesses it
passes to `createAgent`.

Design: `devkit/overview/agent.md` in the [gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus, and the
RFC and decisions it links. Everything a run does once it has started, the tools, the event log, sessions, routing
and media, is the core's: [`@galanov-and-co/agent`](../agent/README.md).

In this file a path under `src/` or `tests/` is this package's, but for the ones the text gives to the core.

## Usage

```typescript
import { builtin, createAgent } from '@galanov-and-co/agent';
import { claude } from '@galanov-and-co/agent-claude';

const agent = createAgent({
  harnesses: { claude: claude({ auth: 'subscription' }) },
  tools: [builtin('read')],
});

for await (const event of agent.run({ input: 'Summarise README.md', model: 'review' })) {
  if (event.type === 'done' || event.type === 'error') console.log(event);
}
```

`claude()` starts nothing and reads no login: the account is read when a session starts. A host that does not
install this package cannot name `claude` in `harnesses`: the import does not resolve, and a harness given as its
auth alone does not type-check and is refused by `createAgent`.

## What the harness does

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
  `sent: false`, and nothing is started, since the SDK has no field for it ([Pictures](../agent/README.md#pictures)).
- **Cost** is Claude's own estimate (`source: 'estimated'`), also on a subscription.
- **Transcripts.** Every session keeps its transcript while the run lives, so a retry or a wake can resume it. Without
  `eventLogDir`, the run's end removes `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<cwd>/<sessionId>.jsonl` and the
  `<sessionId>/` directory of oversized tool results beside it, for every session id the run acknowledged; a session's
  `close()` removes nothing. A process killed before the run ends leaves them behind.

## Commands

Run from `packages/agent-claude/`. The core is built first (`pnpm build` in `packages/agent/`): this package compiles
against its `dist/`, and its tests load the core's sources and test helpers by path.

| Command              | What it does                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm quality:local` | Type-check, lint, format check, build, then the tests with coverage (90% floor) |
| `pnpm test`          | Unit, contract-replay and packed-tarball tests, with coverage |
| `pnpm build`         | Compiles `src/` to `dist/`                                                      |
| `pnpm test:live`     | The live tier, `tests/live/`, on the machine's real login or key (`AGENT_LIVE=1`) |
| `pnpm test:record`   | The live tier, writing each contract case's recording (`AGENT_RECORD=1`)        |

`tests/contract/recordings/claude/` holds this harness's recordings and `tests/contract/docs-frames.json` its docs
frames; how they are written and scrubbed is the core's [Recordings](../agent/README.md#recordings).
