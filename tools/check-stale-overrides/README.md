# check-stale-overrides

The retirement checker for every dependency suppression the portfolio admits.

`portfolio/rules/devops/security-scanning.md` §6 and
`portfolio/rules/devops/licenses.md` §6 require a retirement checker for every
suppression mechanism. A suppression that outlives its cause suppresses nothing
and reads as live policy forever; nothing tells anyone the day its retirement
condition comes true. This tool is what tells them.

## What it checks

| Source | Verdict comes from | `--apply` |
|---|---|---|
| `pnpm-workspace.yaml` → `overrides` | resolve twice — once with the overrides in place, once with them gone — then compare: does anything still land below the override's floor, and does the override move the name *down*? | removes the stale entries |
| `pnpm-workspace.yaml` → `peerDependencyRules.allowedVersions` | remove one allowance, scrub the lockfile, re-resolve: does the peer check still fail? | removes the stale entries |
| Renovate `packageRules[].allowedVersions` in `configs/renovate/default.json` or `renovate.json` | the registry: has anything been published that the cap excludes? | never — reported only |

A Renovate cap is hand-authored policy whose retirement touches the assertion and
the how-to step it is paired with, so a bot must not remove one on its own.

The `allowedVersions` half is judged **only when `strictPeerDependencies: true`
is set in the same file**. With the setting off an unmet peer is a warning, so
removing an allowance can never fail resolution and every entry would report
stale. The unchecked half prints as `SKIPPED`, with its reason and every unjudged
entry — it is never silent.

Every resolution the checker runs passes `--no-optimistic-repeat-install`. That
pnpm fast path compares `node_modules/.pnpm-workspace-state-v1.json` with the
manifests and a fixed set of settings, which leaves out `peerDependencyRules` and
whether a lockfile exists. After any full install, such as a fresh scaffold's, it
answered every allowance probe with `Already up to date` and wrote no lockfile
(gco-devkit#1099).

For a checked allowance, the scrubbed probe uses a fresh temporary modules path.
A successful process must produce a lockfile **and** report resolution progress
before the entry can be graded `STALE`. `Already up to date` is inconclusive,
even if a pnpm minor writes a lockfile. A failed probe is `NEEDED` only when pnpm
reports `ERR_PNPM_PEER_DEP_ISSUES` without another pnpm error code. An unrelated
or mixed failure, or an inconclusive success, exits `2` and leaves the allowance
untouched, including with `--apply`.

**Not in scope, and never could be:** the catalog-boundary test's exclusion list.
It lives inside a TypeScript test file, which this tool neither reads nor could
read. The boundary test polices it from the derivation itself.

## An override key is a selector, and not every selector can be judged here

A pnpm override key is not a package name. `js-yaml@4.3.0`, `js-yaml@>=3.0.0`,
`js-yaml@`, `orval@8.23.0>js-yaml` are four different selectors, and pnpm decides
which edges each one reaches by intersecting the key's range with the **range the
dependent declared** — never with the version that edge resolved to
(`isIntersectingRange`, pnpm 11.15.1 `dist/pnpm.mjs:173737`).

A lockfile records declared ranges for workspace importers only; for a transitive
edge `snapshots:` holds resolved versions alone. So the quantity pnpm decides on
is **absent from the evidence this tool holds**, and the tool grades only the
cells where a sound answer exists:

| Key form | Verdict |
|---|---|
| `js-yaml` (bare, scoped or not) | judged against every edge of the name, which a bare key reaches |
| `js-yaml@^3.13.1` where a resolved version **inside that range** is below the floor | `NEEDED` — that version sits inside some edge's declared range and inside the key range, so the ranges intersect and the override fires there |
| any key whose name resolves **nowhere** in either lockfile, and every resolution is a version | `NOT USED`, removable |
| any key whose name resolves **only at or above the floor**, and the override does not move it down | `STALE`, removable |
| any key whose override resolves the name **lower** than the override-free tree does — a cap or hold-down | `SKIPPED`, never removable. See below |
| any key whose name resolves to a **reference with no version** — git, tarball, `file:` | `SKIPPED`, never removable. See below |
| every other `name@range` key — including `js-yaml@4.3.0` when nothing resolves at 4.3.0 | `SKIPPED`, with the reason. Never removable |
| `js-yaml@` (convergence) | `SKIPPED` — matches on the declared range alone |
| `js-yaml@latest`, `js-yaml@npm:…` (range is not semver) | `SKIPPED` — pnpm can only match these by string equality against a declared specifier |
| `parent>child`, `parent@ver>child` | `SKIPPED` — the lockfile does not record which parent declared an edge |
| any parseable key whose specifier is `catalog:` or `catalog:<name>` | `SKIPPED` — the catalog holds the version, so the entry sets no floor of its own. Never removable |
| a malformed key (`>child`, `parent>`, a name pnpm would reject) | `SKIPPED` — previously it silently became a name that matched nothing |

**`NEEDED` is a claim the lockfile can be wrong about.** It reads a resolution
inside the key range as proof that the key intersects that edge's declared
range. That holds when the declared range is a semver range. When it is not —
`"js-yaml": "npm:js-yaml@3.14.0"` — pnpm can match only by string equality, so
the override does **not** fire, and the tool still prints `NEEDED`. Measured: an
install carrying `'js-yaml@^3': '4.3.1'` over that manifest still resolves
3.14.0. This is an over-confident `NEEDED`, never a deletion — an entry is kept
that could have gone — and closing it needs the same declared-specifier read as
the row above.

`SKIPPED` is the point, not a gap: a control that vouches for a suppression it
cannot see is worse than one that says so. A skipped entry is printed with its
reason and is never offered to `--apply`. If **nothing** in the run reached a
verdict, the run exits `2` rather than pass vacuously — unless every skip is a
withheld verdict on a source that was read
([Withheld is a pass, and it says so](#withheld-is-a-pass-and-it-says-so)).

### Not every resolution is a version

A lockfile key is `<name>@<reference>`, and the reference is a version only
sometimes. Measured, one real `pnpm install --lockfile-only` per declared form
(pnpm 11.15.1, `lockfileVersion: '9.0'`):

| declared in the manifest | `packages:` key | graded? |
|---|---|---|
| `^4.3.2` — registry range | `js-yaml@4.3.2` | yes |
| `https://…/minimist-1.2.5.tgz` — registry tarball | `minimist@1.2.5`, normalised | yes |
| `npm:js-yaml@3.14.0` — alias | `js-yaml@3.14.0` | yes |
| `github:nodeca/js-yaml#4.1.0` | `js-yaml@https://codeload.github.com/…` | **no — `SKIPPED`** |
| `file:../../local-lib` | `local-lib@file:local-lib` | **no — `SKIPPED`** |
| `link:../../local-lib` | **no `packages:` entry at all** | **no — reads as `NOT USED`** |

The last three carry no version to compare against a floor. Reading their
absence as "the name resolves nowhere" is not a cosmetic error: a tree declaring
`"js-yaml": "github:nodeca/js-yaml#4.1.0"` under `'js-yaml': '4.3.1'` resolves
registry 4.3.1, so the override is load-bearing, and `--apply` deleted it —
bare key and version-keyed key alike. Both removable verdicts are now withheld
whenever such a reference is present, and the reference is printed.

**`link:` and `workspace:` remain a hole**, stated rather than hidden: they leave
no `packages:` entry, so a name resolved *only* that way still reads as
`NOT USED`. Reading declared specifiers out of the lockfile's `importers:`
section would close it for direct dependencies and is a follow-up.

### A cap is not a floor

Both removable verdicts compare resolutions against `semver.minVersion` of the
override's specifier — the lowest version it admits. That reads the override as a
**floor**, and for a `'js-yaml': '<4'` cap the floor is `0.0.0`, so nothing is
ever below it. A cap or hold-down would be reported `STALE` at exactly the moment
it is doing its job, and `--apply` would delete it and raise the tree.

So the run resolves the workspace **twice**: once with the overrides in place —
the baseline — and once without the overrides it judges. When any version the
baseline resolves for the name is below any version that second tree resolves, the
override is holding the package *down*, and both removable verdicts are withheld:

```
js-yaml (<4)
  SKIPPED — held down, not held up — with the override js-yaml resolves 3.15.2;
  without it, 4.3.2. An override that LOWERS what a name resolves to is a cap or
  hold-down, not a floor, so it is neither unused nor stale; retire it by the
  condition in its comment
```

Retiring a cap needs the reason it was written — a CVE, a broken peer, an
upstream regression — which lives in the comment beside it and in no lockfile. So
this is a **withholding**, never a verdict: the tool prints both resolutions and
leaves the judgement to a reader.

The baseline is *resolved*, not read off the lockfile already on disk. That file
is evidence only when it is current, and a cap written without a lockfile refresh
would read high — the guard would miss it in the very tree where someone had just
written the cap.

**Three limits, stated rather than implied:**

- **A run whose only entries are guarded caps exits `0`, not `1`.** The entries
  are `SKIPPED`, so nothing in the run reached a verdict, but each was looked at
  and withheld for a named reason, so the run passes and names them
  ([Withheld is a pass, and it says so](#withheld-is-a-pass-and-it-says-so)). It
  still exits `2` when a source went unread beside them.
- **A cap the tree has not yet risen to is still `STALE` and still removable.**
  `'js-yaml': '<5'` over a tree at 4.3.2 resolves 4.3.2 either way, so this tool
  holds no evidence it is a cap at all.
- **Cross-override masking.** The baseline keeps *every* override and the probe
  strips every override it judges, so the two sides can differ by more than the entry
  being judged. A floor on `y` whose newer line pulls in `x@4`, beside a cap
  `'x': '<4'`, makes both sides resolve `x` at 3.x — the guard sees no drop and
  the cap is graded `STALE`.

The last two are closed by exact per-key grading, which removes one override at a
time and re-resolves: galanov-and-co/gco-devkit#490.

## Usage

```bash
check-stale-overrides                  # report
check-stale-overrides --apply          # remove the stale entries and re-resolve
check-stale-overrides --skip-registry  # skip the Renovate half (offline); the skip prints
```

It operates on `process.cwd()`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | something was checked and nothing is stale — **or** every source was read and is empty — **or** every source was read and every entry was withheld for a named reason |
| `1` | stale entries found — `--apply` can remove them |
| `2` | the checker could not do its job |

Exit `2` covers every fail-closed condition: a missing, unreadable or unparseable
`pnpm-workspace.yaml` or `package.json`; a `pnpm.overrides` / `pnpm.peerDependencyRules`
block in the root `package.json`, which **pnpm 11 ignores entirely** so that whatever
it holds resolves nothing while reading as active mitigation; a probe whose failure
does not prove a peer issue; a probe without a lockfile or resolution progress;
**a baseline resolution — the one taken with the overrides still in place — that
failed or produced no lockfile**; a registry lookup that failed; and a run in which
nothing was judged **and at least one source or entry was skipped without being
looked at** — a missing Renovate config, `--skip-registry` over a real cap, a disarmed
peer check, or an override skipped before any probe. A vacuous pass is not a pass.

### The empty set is a pass, and it says so

A project with no override, no peer allowance and no Renovate cap has nothing that
could have gone stale — that is the end state this checker exists to drive projects
towards, and failing it every night would only teach the team to ignore the job. So
when **all three sources were read successfully and all three are empty**, the run
exits `0` and prints a note saying it judged nothing:

> Nothing to check: no override, no peer allowance and no Renovate cap exists in this
> project. … This is a pass on an empty set — it is NOT evidence that any suppression
> was judged.

The distinction is *read and empty* versus *not judged*. An entry that exists but could
not be judged — a non-semver specifier, `--skip-registry`, a disarmed peer check, a
missing Renovate config — is a skip, and a skip still exits `2`.

### Withheld is a pass, and it says so

Some entries are looked at and then deliberately left unjudged: a cap or hold-down
(`SKIPPED — held down, not held up`), or a key such as `eslint>minimatch` whose edge
the lockfile cannot decide (`SKIPPED — undecidable from the lockfile`). Both are
decided **after** the probe has run and both lockfiles were read, and keeping a needed
override cannot change either one. A `catalog:` specifier is withheld too, with no probe:
the catalog holds its version, and whatever updates the catalog keeps it current. Failing on them would fail every scheduled run with
nothing anyone could fix. So when **every source was read, and every entry in them is
either empty or withheld this way**, the run exits `0` and prints a note naming each
withheld entry:

> Nothing judged, 4 withheld: every source was read, and each entry below was looked at
> and withheld for the reason printed beside it above — … This is a pass because keeping
> a needed override cannot change it — it is NOT evidence that any of them is still needed.

Withheld is narrower than skipped. Any other skip beside it — an override skipped before
the probe, a disarmed peer check, a missing Renovate config, `--skip-registry` over a
real cap — or any error keeps the run at `2`.

## Interrupt safety

The overrides probe works by writing a **stripped** `pnpm-workspace.yaml` — no
judged override and none of their justification comments; a skipped entry such as
a `link:` stays in place — re-resolving, and restoring the original from a
`.override-check-backup` copy. Two independent mechanisms cover that window.

**1. `SIGINT` / `SIGTERM` handlers.** Their default disposition is *terminate*, which
fires from the kernel mid-instruction and leaves the stripped file on disk. Installing a
handler replaces that default; the process survives and the run's own restore completes
normally. Measured before/after with a `SIGINT` delivered 1.2 s into the probe: without
the handler `pnpm-workspace.yaml` was left stripped with two orphaned backups beside it;
with it, the file came back byte for byte and no backup survived.

The trade, stated plainly: **Ctrl-C no longer stops a run in flight.** A signal that
arrives while the (fully synchronous) run sits inside `execFileSync` is swallowed — it
neither kills the process nor invokes the JS callback — so the run finishes, bounded by
the 300 s `pnpm` timeout per probe. A killable-but-destructive checker was the worse of
the two. The callback itself is defence in depth for the day this run gains an `await`.

**2. Startup recovery, for the deaths nothing can catch.** `SIGKILL` and power loss have
no handler. So a run that finds a `.override-check-backup` on startup knows the previous
one died inside the window: it restores the file, deletes the backup and prints what it
did, before reading anything. A backup identical to its file is cleaned up and reported
as harmless rather than announced as a recovery, and a backup that cannot be *read* is an
exit `2` — never a silent guess.

The backups are git-ignored, so an interrupted run can never leave something committable.

## Rewriting is comment-preserving

`--apply` rewrites `pnpm-workspace.yaml` through `yaml`'s `parseDocument` +
`toString`, never a regex. Every entry in that file carries a multi-line
justification and a retirement condition; the diff of an `--apply` run is exactly
the stale entries and the comments attached to them, and nothing else.

## History

Before [gco-devkit#191](https://github.com/galanov-and-co/gco-devkit/issues/191)
this tool read the root `package.json` alone — the file pnpm 11 ignores. Run in a
real repository it printed `No overrides found in package.json.` and exited 0
while a live emergency override sat in `pnpm-workspace.yaml`. Two further bugs
made the verdict path itself unreliable: `parseMinVersion` matched `>=` only, so
every exact pin was dropped unjudged, and the override key was fed to the lockfile
search whole (`js-yaml@4.3.0`), which matches nothing — so a live override
reported `NOT USED`, and `--apply` deletes what it calls unused.

#191 fixed that by reducing every key to its package name, which is what
[gco-devkit#342](https://github.com/galanov-and-co/gco-devkit/issues/342) is: the
reduction throws away the range and the parent, the two things that decide which
edges an override reaches, so an entry was graded on evidence about edges its
selector cannot touch — `'js-yaml@4.3.0': '4.3.1'` reported `NEEDED` forever on a
`js-yaml@3.x` edge, and could never be retired by this control. The same three
lines read any `>` as the parent delimiter, so `js-yaml@>=3.0.0` parsed to the
package name `=3.0.0`, matched nothing, reported `NOT USED`, and `--apply` deleted
a live CVE floor with its justification comment. The key is now parsed with pnpm's
own grammar and graded per the table above.
