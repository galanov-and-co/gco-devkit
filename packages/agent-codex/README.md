# @galanov-and-co/agent-codex

The Codex harness of [`@galanov-and-co/agent`](../agent/README.md): `codex({ auth: 'subscription' })` builds it, and
`createAgent` takes it under the name `codex`. It runs each session on its own `codex app-server` process, logged in
on the machine with ChatGPT (`codex login`).

**Requires Node >= 22.19.0.** The binary comes with the package: `@openai/codex` is its dependency, pinned exactly,
and the harness spawns the binary of that copy. It runs on Node only: it has no edge build, and the core's edge
build refuses it by name.

## Install

```bash
pnpm add @galanov-and-co/agent @galanov-and-co/agent-codex
```

The package holds its vendor packages as its own dependencies, each pinned at one exact version, and names the core
as a peer: install the two side by side. The core holds no vendor package, so a host installs only the harnesses it
passes to `createAgent`.

Design: `devkit/overview/agent.md` in the [gco-wiki](https://github.com/galanov-and-co/gco-wiki) corpus.
Everything a run does once it has started, the tools, the event log, sessions, routing and media, is the core's: [`@galanov-and-co/agent`](../agent/README.md).

In this file a path under `src/` or `tests/` is this package's, but for the ones the text gives to the core.

## Usage

```typescript
import { builtin, createAgent } from '@galanov-and-co/agent';
import { codex } from '@galanov-and-co/agent-codex';

const agent = createAgent({
  harnesses: { codex: codex({ auth: 'subscription' }) },
  tools: [builtin('all')],
});

for await (const event of agent.run({ input: 'Translate the keys', model: 'implementation' })) {
  if (event.type === 'done' || event.type === 'error') console.log(event);
}
```

`codex()` starts nothing and reads no login: a process is spawned when a session starts. A host that does not
install this package cannot name `codex` in `harnesses`: the import does not resolve, and a harness given as its
auth alone does not type-check and is refused by `createAgent`.

The harness tells the app-server which client is calling as `clientInfo`: the name `@galanov-and-co/agent`, as the
recordings hold it, and this package's version (`src/version.ts`, which release-please rewrites at each release).

## What the harness does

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
  | `none`    | none: no shell, no `view_image` and no environment, and our short system prompt                                                                                 | ours only; the user's and project's servers are disabled by name                                                                                                                                                                                                                                                         |
  | `builtin` | `read` and `all` both: `exec_command`, `write_stdin`, `apply_patch`, `view_image`; `read` runs them in a read-only sandbox, `all` in one that can write the cwd | ours only, as at `none`                                                                                                                                                                                                                                                                                                  |
  | `full`    | as `builtin`                                                                                                                                                    | plus the agent's `mcp` servers; with `workspace: true`, also the user's and project's servers, hooks and `AGENTS.md`. With no `builtin` entry the thread has no environment, so `AGENTS.md` is not sent; the declaration lists this as a known gap. An elicitation from a server not enabled for the session is declined |

  **Inert residue:** the pinned Codex 0.169.0 has no tool or feature switch for two kinds of tool, so the model is
  offered them beyond the table. `apply_patch` is offered on a thread with no environment (`none`, and `full` with no
  `builtin` entry), and a call is refused, since there is no environment to write in. The MCP resource tools
  (`list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`) are offered at every level; below
  `full` no server is enabled, so a call reaches none. `view_image` is turned off where no built-in is given.

  Codex wraps every tool, ours included, in its own `exec` and `wait` tools; that pair is always there. Codex's
  subagents, web search, plugins, apps and image generation are off at every level, and a request to run a command
  or edit a file outside the sandbox is declined.

- **Commands on Linux need user namespaces.** Codex runs each command under bubblewrap, which needs unprivileged
  user namespaces. Under Docker's default seccomp profile, every command at `read` or `all` exits 1 with "bwrap: No
  permissions to create a new namespace".
- **Background work ends with the turn.** A command the model leaves running past its call's wait would outlive the
  turn, and no thread or user setting turned that off on 0.157.1, where it was measured; the clean stays on 0.169.0.
  So when a turn ends, the adapter has the app-server clean the thread's background terminals before it reports the
  end. A clean unanswered within 5 s ends the turn anyway. If the app-server exits during the clean, a failed turn's own error wins. A completed turn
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
  started, since the turn's image input has no field for it ([Pictures](../agent/README.md#pictures)).
- **Cost** is unknown (`source: 'unknown'`); token usage is the vendor's.
- **Transcripts.** Every thread keeps its rollout while the run lives, so a retry or a wake can resume it. Without
  `eventLogDir`, the run's end removes each rollout file the thread answers named, once checked to be a `.jsonl` file
  under `<CODEX_HOME>/sessions/` named for the thread. A process killed before the run ends leaves them behind.

## Commands

Run from `packages/agent-codex/`. The core is built first (`pnpm build` in `packages/agent/`): this package compiles
against its `dist/`, and its tests load the core's sources and test helpers by path.

| Command              | What it does                                                                    |
| -------------------- | ------------------------------------------------------------------------------- |
| `pnpm quality:local` | Type-check, lint, format check, build, then the tests with coverage (90% floor) |
| `pnpm test`          | Unit, contract-replay, mock-provider and packed-tarball tests, with coverage |
| `pnpm build`         | Compiles `src/` to `dist/`                                                      |
| `pnpm test:live`     | The live tier, `tests/live/`, on the machine's real login or key (`AGENT_LIVE=1`) |
| `pnpm test:record`   | The live tier, writing each contract case's recording (`AGENT_RECORD=1`)        |

`tests/contract/recordings/codex/` holds this harness's recordings and `tests/contract/docs-frames.json` its docs
frames; how they are written and scrubbed is the core's [Recordings](../agent/README.md#recordings).

`pnpm gen:codex-protocol` writes `src/protocol/` anew from the pinned binary;
`tests/integration/codex-protocol.integration.test.ts` holds the committed files to it byte for byte.
The generated types come from OpenAI Codex, under Apache-2.0; its notice is in [NOTICE](NOTICE), which the package
ships.
