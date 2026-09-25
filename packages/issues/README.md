# @galanov-and-co/issues

The work-tracking verbs for the `GCO Portfolio` GitHub project: capture a finding, groom it, promote
it, start it, log progress against it, and hang it under a parent. Every consumer repository runs the
same verbs through the same `issues:*` scripts.

The rules these verbs enforce are `portfolio/rules/work-tracking.md` in the `gco-wiki` corpus, and
the procedures are in `portfolio/how-to/track-work.md`. This README covers the package only.

## Node-only

This is a **tooling library**, not a runtime library (`portfolio/rules/packages/shared-packages.md` §1
in the `gco-wiki` corpus). It spawns two binaries from `PATH` and cannot run without them:

| Binary | What it is used for |
|---|---|
| `gh` | every call to the GitHub API — the verbs, and both schema commands (`src/gh.ts`) |
| `git` | `schema verify --pending <base-ref>` only: it reads the base schema with `git show` (`src/git.ts`) |

Neither is bundled or version-pinned here; `gh` must already be authenticated (`gh auth status`).
A binary that is missing is reported as such rather than as an API failure.

Because it spawns processes it depends on Node built-ins, so it never runs in a Cloudflare Worker or
on Hermes. **Requires Node >= 26.5.0** — the floor this repository already targets: the root
`package.json` declares `"node": ">=26.5.0"` and every workflow that runs this package, including
`gco-issues-schema-verify.yml`, sets `node-version: 26.5.0`.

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
| `capture --repo <name> --title <t> [--body <b>] [--type <issue type>] [--force]` | Dedupes against open issues, creates the issue with `needs-triage`, and adds it to the board at `Status=Inbox`. It leaves Priority and Effort empty. |
| `capture … --priority <P0..P3> --incident` | The incident exception: sets the band at capture. `--priority` without `--incident` is refused, and so is `--incident` on its own. |
| `set --issue <ref> [--priority <band> --rationale <r>] [--effort <size>]` | Grooms an issue. `--priority` prints the target band first and needs a rationale citing a peer. It stamps `Groomed`, removes `needs-triage` and posts the rationale. |
| `set --issue <ref> --escalate` | Applies `needs-human`. Refused unless the issue already carries a `Priority` or this same call sets one: an escalated item is ranked, not parked. |
| `set --issue <ref> --resolve` | Removes `needs-human`. Idempotent — an issue that is not carrying it exits `0` and sends no mutation, so a retried resume does not fail on its second attempt. |
| `park --issue <ref> --rationale <r>` | Stamps `Groomed`, then moves the issue to `Status=Watch`. |
| `reject --issue <ref> --rationale <r>` | Stamps `Groomed`, then closes the issue as not planned. |
| `ready --issue <ref>` | Promotes one groomed item to `Status=Ready`. |
| `ready --all [--limit N]` | Promotes up to N groomed items (default 20) from `Inbox`, in canonical order, and reports what is left. |
| `start --issue <ref>` | Moves the issue to `Status=In Progress`, but only if it is groomed and `Ready`. |
| `log --issue <ref> --message <m>` | Posts a phase-boundary comment. It fails soft: a network failure warns and exits `0`. |
| `add --issue <ref>` | Puts an existing issue on the board, or seeds a missing status: `Inbox` for an open issue, `Done` for a closed one. |
| `link --issue <ref> --parent <ref>` | Makes the issue a sub-issue of the parent. It never re-homes a child that already has a parent. |
| `list --role <role>[,<role>] [--not <role>[,<role>]] [--limit N]` | Lists the items carrying every named role and none of the `--not` roles, in canonical order (default limit 20), through `query()`. |
| `install-scripts [--check]` | Writes the script block, as described in Install. |

`<ref>` is `owner/repo#N`, `repo#N` or an issue URL.

An option-valued flag (`--priority`, `--effort`, `--type`) takes the option's key or its display name,
in any case: `--effort xs`, `--effort XS` and `--effort Xs` write the same option. A value that is
neither is refused, and the refusal lists every valid option in both forms, e.g. `XS (xs), S (s), M
(m), L (l)`. `set` refuses `--status`: only `start`, `ready` and `park` write `Status`.

**Exit codes:**

- `0`: the verb did what it was asked.
- `1`: the verb refused.
- `2`: the verb could not run.

On `2`, nothing is ever saved locally, and the verb prints the item text. If nothing had been
written, the footer says so and you can file the item by hand. If something had, the footer lists
each write that landed and tells you not to file the item again. Exit `2` does **not** mean nothing
was written. A verb that makes several writes cannot make them
atomic, so it can fail after some have landed:

- `capture` creates the issue, then adds it to the board, then sets `Status` (and `Priority` for an
  incident). If a later step fails, the issue exists; the output names its URL and says what is
  missing.
- `set --priority`, `park` and `reject` write fields, remove the label, post the rationale and then
  move or close the issue, in that order, and stop at the first failure.
- `add` and `link` add an issue to the board before seeding its `Status` — `Done` when the issue is
  closed, `Inbox` when it is open; `link` also adds either end before hanging the child under the
  parent.
- `ready --all` sends promotions in batches. A failure reports how many items were promoted before
  it, names every item that was refused and why, and sends no later batch.

Every failed write prints GitHub's own reason and `gh`'s exit status. Before re-running, check what
landed: a re-run of `capture` finds the issue it created as a duplicate, and a re-run of `set`,
`park` or `reject` posts its rationale comment again.

## API cost

Every call is `gh api graphql`. Free text (titles, bodies, rationales, messages) is sent as GraphQL
variables. Every query selects `rateLimit { cost remaining }`. A mutation cannot select it, so
`--verbose` counts mutations as unreported.

- **Field and option IDs:** resolved once per process, in the same request as the verb's first read.
  There is no cache.
- **Board scans:** used by `set --priority`, and by `query()` (so `ready --all` and `list`) when a
  filter or the canonical sort touches a project field. A scan refuses to start below 100 remaining
  points.
- **Search:** `query()` answers from one Search request instead when every filter is an organization
  issue field or a label.
- **Batching:** `ready --all` sends its promotions as aliased mutations, 50 to a request.

`BUDGETS` in `src/budgets.ts` declares each verb's call ceiling per pool (`graphql`, `search`, `cli`),
and the test suite fails any verb that exceeds it.

## The issue schema

`issue-schema.yaml`, shipped in the package, declares the work store: the organization and project,
every field and its options, the issue types and the labels. `issue-schema.schema.json` constrains
it, and `loadSchema()` validates against that and against the package's own code:

- Every entry carries a `key`, derived from `name` (lowercase, each run of characters that are not
  a letter or digit becomes `-`, so `In Progress` is `in-progress` and `autorelease: pending` is
  `autorelease-pending`) unless the file overrides it. A derived key must match
  `^[a-z][a-z0-9]*(-[a-z0-9]+)*$` like an explicit one: `2FA`, `Größe` and `🚀` each need an explicit
  `key:`. Code, `roles` lookups and `query()` use keys; `name` is GitHub's display string and what is
  matched against the live store.
- `roles` say what an entry means to a consumer: `entry-state`, `startable`, `post-promotion`,
  `terminal`, `ordering`, `grooming`, `grooming-gate`, `human-gated`, `pr-check-exempt`.
- `written_by`, `applied_by` and `removed_by` name who writes an entry: a verb that writes to the
  store, with its flags, `hand` or `github`. The loader refuses a writer this package does not
  implement, and `list`, `schema` and `install-scripts`, which write nothing to the store.
- The loader also refuses a file that drops a key the code reads, or whose `Status` no longer
  singles out the state each verb seeds, accepts or writes.

No verb holds a display string: `ready` refuses to write over any option carrying
`post-promotion`, `start` accepts the `startable` option, and each writes the option its
`written_by` names.

## Schema verbs

`schema verify` and `schema apply` are maintenance and CI commands. Run them as
`pnpm exec issues schema …`; they get no `issues:*` script. Both read the live store with one
request per surface: the organization's issue fields and issue types, the project's fields and
options, the project's built-in workflows (a request of their own), and the labels and bot configuration files (`.github/dependabot.yml` or `.yaml`,
`renovate.json`, `renovate.json5`, `.github/renovate.json`, `.renovaterc`, `.renovaterc.json`, the
release-please config) of every repository GitHub does not mark archived. Reading a bot configuration needs Contents read on every repository. Reading the project's
built-in workflows with an App installation token needs Projects **write**: GitHub refuses them under
Projects read, and the read exits 2 naming them. A listing that comes
back truncated, or without a `totalCount`, is refused rather than diffed.

`schema verify` also reads every project item, archived included, and checks each issue's `Status`
against its state (galanov-and-co/gco-portfolio#151). A closed issue must sit at `Done`; an open
issue must not. The scan stops at 50 pages of 100 items and exits 2 past them. The drifted items'
timelines are read, 50 to a request, for the write that set each one's current `Status`:

```text
<repo>#<n>: CLOSED at <status|none>, expected Done (closed <closedAt>; Status last written by <login> at <ts>) — remedy: reopen, then re-close with the same reason
<repo>#<n>: OPEN at Done (Status last written by <login> at <ts>) — remedy: set Ready by hand
```

`<repo>#<n>` becomes `<owner>/<repo>#<n>` for an issue outside the organization. GitHub records a
timeline event after a lag of at least ~2 h (measured 2026-09-23 16:54Z; no upper bound measured),
and an earlier event can arrive while the one that caused the drift has not. So a writer is named only when the newest event wrote the item's current
`Status` at or after the value's `updatedAt`, or wrote `''` for an item with no `Status`. Otherwise
the line prints `Status last written by: actor not yet recorded (Status set <updatedAt>)` in its
place, without the parenthesis for an item with no `Status`. An open issue with no
`Status` is counted, not drift. Pull requests and draft items are counted and skipped. The check
reads only; it never writes a `Status`.

- `--schema <path>` verifies or applies that file instead of the bundled one.
- `schema verify --pending <base-ref>` reads the base's schema with `git show <base-ref>:./<file>`,
  run in the directory of the file being verified, so pair it with a `--schema` path inside the
  repository. Identity is the key, and the base is checked against the JSON Schema and the key
  rules only — never this package's writer or reference checks — so a base written for older code
  still loads. Relative to the base:
  - A field, option, issue type or label the file adds may be absent from the store.
  - A field whose only change is its `location` (and `pinned_to`) may be absent at its new location
    while its old object still stands.
  - A declaration the file removes is a `removed` finding while the store still carries the object,
    and no finding once the object is gone.
  - A field whose `key` changes while its `name` and `location` stay the same is a `key_changed`
    finding naming both keys, not a removal.
  - A name rename, a type change, an option-set change, and any change riding along with a
    relocation are drift.

`schema verify` reports these findings, each naming what the schema says and what the store has:

| Finding | Meaning |
|---|---|
| `unresolved` | A declared field, issue type or project field does not exist |
| `option_missing` / `option_extra` | A `verify: exact` field lacks a declared option, or carries an undeclared one |
| `label_missing` | A declared label is absent from a repository in scope |
| `undeclared_project_field` / `undeclared_issue_field` | A custom field nothing declares |
| `bot_label_missing` | A label a bot configuration names does not exist in that repository |
| `removed` | `--pending` only: the file drops a declaration the base has, and the store still carries it |
| `key_changed` | `--pending` only: a base field's `key` changed while its `name` and `location` did not |
| `workflow_enabled_mismatch` | A declared built-in project workflow is on where the schema says off, or the reverse |
| `workflow_missing` / `workflow_undeclared` | A declared workflow the API does not list, or a listed one the schema does not declare |
| `workflow_duplicate` | The API lists one workflow name more than once |

The API lists only the workflows configured on the project's Workflows page, and only the web UI
changes them: apply reports a workflow finding and never touches it.

A label nothing declares is not a finding.

`schema apply` is a dry run unless `--apply` is passed. It creates only a missing declared label and
a missing organization issue field, with its options. It never renames, deletes or reorders
anything. An undeclared object, an extra option, a missing project field or issue type, and a
missing bot-named label are reported and left alone. **An option add is refused on both surfaces**,
a missing option on an existing issue field or on `Status`. The only mutations replace the whole
option list, and on the project that replacement cleared every item's value
(galanov-and-co/gco-portfolio#36). The report names the field and the option; add it by hand.
A finding apply refuses or reports is still drift, so it exits `1` whenever one remains, in a dry run
and after creations have landed.

| Command | `0` | `1` | `2` |
|---|---|---|---|
| `schema verify` | the store matches and no item's `Status` drifted | schema drift or status drift, both sides printed | could not run: the schema did not load, `gh` or `git` failed, a listing was truncated, the item scan passed 50 pages, or a drifted item's history could not be read |
| `schema verify --pending <ref>` | nothing is absent except what the file adds or relocates, and nothing it removes is still live; status drift is printed, not failed | any other schema drift | as above, or an item's content could not be read |
| `schema apply` | the plan closes every finding | the plan leaves a refused or reported finding | as above |
| `schema apply --apply` | every planned creation landed, and nothing was refused or reported | a refused or reported finding remains, whether or not creations landed | as above, or a creation failed (the report says what landed; a re-run skips what exists) |

## Library

Every verb is a function from a context to an exit code. Build the context with `createVerbContext`;
every option has a working default, and `gh` defaults to spawning the real binary.

```ts
import { createVerbContext, parseArgs, start, main } from '@galanov-and-co/issues';

const context = createVerbContext({ flags: { issue: 'gco-wiki#12' }, gh: myGhRunner, log: myLogger });
const code = await start(context);
context.ledger.summary(); // what the calls cost

// Or from a command line, exactly as the binary runs it:
const same = await main({ argv: ['start', '--issue', 'gco-wiki#12'], gh: myGhRunner });
```

`parseArgs(argv).flags` gives a verb its flags from a command line. `runCli` is `main` that also sets
`process.exitCode`. The test suite never spawns `gh`.

`loadSchema()`, `diffSchema(spec, live)` and `query()` are the contract the agent hub imports.
`diffSchema` is pure and judges only the surfaces it is given, so a caller that read project and
issue fields and no labels gets no label findings.

```ts
import { createVerbContext, diffSchema, loadSchema, query } from '@galanov-and-co/issues';

const context = createVerbContext({ gh: myGhRunner });
const picked = await query({ context, role: 'startable', not: { role: 'human-gated' }, sort: 'canonical', limit: 5 });
if (picked.ok) console.log(picked.read, picked.matched, picked.items);
```

`query()` takes roles, never display strings:

- **What a role selects.** A role on an option selects items whose field holds that option. A role
  on a field selects items where the field has any value. A role on a label selects issues carrying
  it. A role on several entries matches any of them.
- **Combining roles.** Every `role` must hold, and no `not` role may. A `not` role that no entry
  carries excludes nothing; a `role` that no entry carries is refused.
- **Order.** `sort: 'canonical'` orders by the `ordering` field's options, first option first. Next
  comes the time at the current `Status` (board reads only), then the issue number.
- **The read.** Filters and a sort that touch only issue fields and labels are one Search request,
  scoped to the project. Anything on the project reads the board.
