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
| `pnpm-workspace.yaml` → `overrides` | re-resolve with the overrides gone, then read the lockfile: does anything still land below the override's floor? | removes the stale entries |
| `pnpm-workspace.yaml` → `peerDependencyRules.allowedVersions` | remove one allowance, scrub the lockfile, re-resolve: does the peer check still fail? | removes the stale entries |
| Renovate `packageRules[].allowedVersions` in `configs/renovate/default.json` or `renovate.json` | the registry: has anything been published that the cap excludes? | never — reported only |

A Renovate cap is hand-authored policy whose retirement touches the assertion and
the how-to step it is paired with, so a bot must not remove one on its own.

The `allowedVersions` half is judged **only when `strictPeerDependencies: true`
is set in the same file**. With the setting off an unmet peer is a warning, so
removing an allowance can never fail resolution and every entry would report
stale. The unchecked half prints as `SKIPPED`, with its reason and every unjudged
entry — it is never silent.

**Not in scope, and never could be:** the catalog-boundary test's exclusion list.
It lives inside a TypeScript test file, which this tool neither reads nor could
read. The boundary test polices it from the derivation itself.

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
| `0` | something was checked and nothing is stale |
| `1` | stale entries found — `--apply` can remove them |
| `2` | the checker could not do its job |

Exit `2` covers every fail-closed condition: a missing, unreadable or unparseable
`pnpm-workspace.yaml` or `package.json`; a `pnpm.overrides` / `pnpm.peerDependencyRules`
block in the root `package.json`, which **pnpm 11 ignores entirely** so that whatever
it holds resolves nothing while reading as active mitigation; a probe that failed to
resolve; a probe that produced no lockfile to judge against; a registry lookup that
failed; and a run in which **nothing at all was checked**. A vacuous pass is not a pass.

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
