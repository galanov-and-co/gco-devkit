# @galanov-and-co/gco-doctor

Single entry point for GCO project compliance and production-readiness checks:
scaffold conformance, asset/SEO readiness, database structure, and wiki-native
project profile.

```
gco-doctor [--root <path>]   # default: current working directory
gco-doctor --rule <name>     # run a single named rule
gco-doctor --list            # list available rules
```

Rules: `scaffold`, `assets`, `seo`, `db-structure`, `project-profile`. Exits
non-zero if any rule reports an error.

`expo-notifier` (H1 of the adoptable-SDK notifier's heartbeat) is authored and
tested but **not yet registered**: it requires a repository whose pnpm workspace
declares a named catalog containing an `expo` key to carry a workflow with a
`schedule:` trigger calling `gco-mobile-expo-adoptable.yml@v1`, and the caller
template that satisfies it has not shipped yet. `src/runner.ts` carries the
ordering constraint in full.

The `project-profile` rule is advisory
(warn-only): it nudges projects toward the wiki-native model (no local `docs/`,
a reachable `gco-wiki` checkout with the project's section, and wiki wiring in
`.claude/settings.json`) without failing pre-wiki repos.
