# @galanov-and-co/issues

The work-tracking verbs for the `GCO Portfolio` GitHub project: capture a finding, groom it, promote
it, start it, log progress against it, and hang it under a parent. Every consumer repository runs the
same verbs through the same `issues:*` scripts.

The rules these verbs enforce are `portfolio/rules/work-tracking.md` in the `gco-wiki` corpus, and
the procedures are in `portfolio/how-to/track-work.md`. This README covers the package only.

## Install

```sh
pnpm add -D @galanov-and-co/issues
pnpm exec issues install-scripts
```

`@galanov-and-co/*` is restricted on GitHub Packages. For registry auth, see
`devkit/how-to/read-github-packages-in-ci.md`. Without the devDependency,
`pnpm dlx @galanov-and-co/issues <verb> …` also works.

`install-scripts` writes one `"issues:<verb>": "pnpm exec issues <verb>"` script per item verb into the
`package.json` of the directory it runs in:

- Scripts outside `issues:*` are never touched, and key order, indentation and trailing newline are
  kept.
- A script with a different value is rewritten in place and named in the report.
- An up-to-date file is left byte for byte.
- `install-scripts --check` writes nothing and exits `1` when a change would be made, so a CI step
  or `gco-doctor` can use it.

## Verbs

| Verb | What it does |
|---|---|
| `capture --repo <name> --title <t> [--body <b>] [--type Task\|Bug\|Feature] [--force]` | Dedupes against open issues, creates the issue with `needs-triage`, and adds it to the board at `Status=Inbox`. It leaves Priority and Effort empty. |
| `capture … --priority <P0..P3> --incident` | The incident exception: sets the band at capture. `--priority` without `--incident` is refused, and so is `--incident` on its own. |
| `set --issue <ref> [--priority <band> --rationale <r>] [--effort <size>]` | Grooms an issue. `--priority` prints the target band first and needs a rationale citing a peer. It stamps `Groomed`, removes `needs-triage` and posts the rationale. |
| `park --issue <ref> --rationale <r>` | Stamps `Groomed`, then moves the issue to `Status=Watch`. |
| `reject --issue <ref> --rationale <r>` | Stamps `Groomed`, then closes the issue as not planned. |
| `ready --issue <ref>` | Promotes one groomed item to `Status=Ready`. |
| `ready --all [--limit N]` | Promotes up to N groomed items (default 20) from `Inbox`, in canonical order, and reports what is left. |
| `start --issue <ref>` | Moves the issue to `Status=In Progress`, but only if it is groomed and `Ready`. |
| `log --issue <ref> --message <m>` | Posts a phase-boundary comment. It fails soft: a network failure warns and exits `0`. |
| `add --issue <ref>` | Puts an existing issue on the board at `Inbox`, or seeds a missing status. |
| `link --issue <ref> --parent <ref>` | Makes the issue a sub-issue of the parent. It never re-homes a child that already has a parent. |
| `install-scripts [--check]` | Writes the script block, as described in Install. |

`<ref>` is `owner/repo#N`, `repo#N` or an issue URL.

**Exit codes:**

- `0`: the verb did what it was asked.
- `1`: the verb refused.
- `2`: the verb could not run.

On `2`, nothing was written. The verb prints the item text so you can file it by hand, and never
saves a local copy.

## API cost

Every call is `gh api graphql`. Free text (titles, bodies, rationales, messages) is sent as GraphQL
variables. Every query selects `rateLimit { cost remaining }`. A mutation cannot select it, so
`--verbose` counts mutations as unreported.

- **Field and option IDs:** resolved once per process, in the same request as the verb's first read.
  There is no cache.
- **Board scans:** used only by `set --priority` and `ready --all`. A scan refuses to start below 100
  remaining points.
- **Batching:** `ready --all` sends its promotions as aliased mutations, 50 to a request.

`BUDGETS` in `src/budgets.ts` declares each verb's call ceiling per pool (`graphql`, `search`, `cli`),
and the test suite fails any verb that exceeds it.

## Library

```ts
import { main, runCli, capture, BUDGETS, ITEM_VERBS, scriptBlock } from '@galanov-and-co/issues';

const code = await main({ argv: ['start', '--issue', 'gco-wiki#12'], gh: myGhRunner });
```

`main` returns the exit code, and `runCli` also sets `process.exitCode`. Every dependency (`gh`, the
logger, today's date, the owner and the project number) is injectable. The test suite never spawns
`gh`.
