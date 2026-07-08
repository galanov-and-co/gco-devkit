# Knowledge Base Strategy — Centralized Wiki Hub

**Last Updated:** 2026-07-07
**Status:** Adopted — centralized `gco-wiki` hub under the `~/Code/gco/` workspace root. (The federated design in §7 was the
initial recommendation; kept as the documented evolution path if wiki-scale pain materializes.)

---

## 1. Decision

All GCO knowledge lives in one repo: **`gco-wiki`**, cloned under the `~/Code/gco/` workspace root beside every portfolio
repo. The wiki repo hosts three things: the documentation corpus, the `gco-mcp` server (republished as
`gco-wiki-mcp`), and the docs-structure validation (self-validating, like `docs/gco` today). `gco-mcp` and the docs
corpus therefore move out of the devkit.

Taxonomy (top-level, flat):

```
gco-wiki/
  wiki/                                    # the knowledge corpus (all documents)
    core/{rules, how-to, overview}         # universal standards (absorbs docs/gco)
    devkit/{overview, rules, planning, …}  # devkit is a portfolio member like any other
    <project-or-component>/{overview, rules, how-to, planning, …}
    INDEX.md / backlog.md                  # portfolio map + portfolio backlog
  wiki-mcp/                                # MCP server code + docs validator
```

Path scheme simplifies: `docs()` paths become explicit (`core/rules/git.md`, `billing/how-to/integrate.md`) against a
single root — the two-root dual-resolution disappears. Precedence is path-based: `<project>/rules/x.md` overrides
`core/rules/x.md`.

Project repos keep **code only** (plus ephemeral, gitignored execution cache — see §3.B). No `docs/` directory.

Guardrail — **link, don't restate:** the wiki never duplicates a fact a component repo can state closer to the code.
Volatile contracts (OpenAPI specs, generated types, quickstart commands) stay in the owning repo; the wiki carries
stable narrative plus pointers.

## 2. Target state

| Concern | Mechanism |
|---|---|
| Workspace | `~/Code/gco/<repo>` convention; wiki at `~/Code/gco/gco-wiki` |
| Read/discovery | `gco-mcp` resolves wiki root: workspace walk-up → env override → bundled corpus snapshot (own package) |
| Catalog | Single-root, path-based precedence; project sections surfaced by relevance (see §5.1) |
| Write path | Direct edits; template ships `additionalDirectories` (Claude) / sandbox root (Codex) for `../gco-wiki`; symlink documented as vendor-neutral alternative |
| Sessions | Rooted at project repo (hooks, gates, permission scoping intact); never at `~/Code/gco/` |
| Bootstrap fallback | One npm package published from the wiki repo: `@galanov-and-co/gco-wiki-mcp` (renamed from `gco-mcp`) bundling the **full wiki snapshot** — `npx -y` works on a checkout-less box and serves the snapshot |
| Validation | Docs-structure checks live in the wiki repo, built into `wiki-mcp` (shared scanner, `gco-wiki-mcp validate`), gated by `wiki/**`-scoped lefthook pre-commit + CI backstop; project-side gco-doctor drops its docs rule |
| Freshness | Live disk reads (always latest); mechanical path/link checks in wiki CI (resolve references against actual repos) |
| VPS era | Provision = clone wiki + project repo; `git pull` cadence; watch-trigger: push contention on wiki from parallel agents |

## 3. Action plan

### A. Create gco-wiki + migrate content
1. Create repo with the §1 taxonomy; seed `INDEX.md` (portfolio map: name, description, git URL — doubles as
   provisioning manifest) and `backlog.md` (absorbs `docs/devkit/planning/backlog.md`).
2. Migrate `docs/gco` → `wiki/core/`; `docs/devkit` → `wiki/devkit/`.
3. Move the `gco-mcp` package from devkit into the wiki repo, renamed `@galanov-and-co/gco-wiki-mcp` (old `gco-mcp`
   and `gco-docs` packages deprecated); wire release-please there; package bundles the corpus (full-snapshot
   fallback).
4. Move docs-structure validation (currently `gco-doctor` docs rules) into `wiki-mcp` (sharing the server's scanner,
   exposed as `gco-wiki-mcp validate`), gated by a `wiki/**`-scoped lefthook pre-commit with CI as backstop.

### B. Knowledge/state handling
5. Planning docs (plan.md, phase docs — the **authoritative, committed** execution state via progress checkboxes)
   move to wiki `<project>/planning/`. The ephemeral `execution-state.json` cache (gitignored, never committed,
   plan.md wins on conflict) follows the plan directory — gitignored in the wiki repo. No separate state dir needed.
6. `state-reader` scans wiki `<project>/planning/` instead of `<cwd>/docs/planning/`, using the project-identity
   mapping (§3.E.13).
7. Accepted trade-off: phase-progress commits land in the wiki repo, decoupled from code commits/branches — fine
   solo; this is the first thing to revisit if fleet-era contention appears (§4).

### C. gco-mcp
8. Wiki root resolution chain (§2); single-root catalog with path-based precedence; update the three `server.ts`
   tool-description strings (currently "two-section: core + project").
9. Delete dead `start.sh` (pre-extraction relic: runs `npx tsx utils/mcp/server.ts`, a path from the old
   new-project-template layout that doesn't exist here; real entry is `bin` → `dist/server.js`).

### D. gco-doctor (devkit)
10. Drop docs rules (moved to wiki, §A.4); add project-repo profile checks (no `docs/`, wiki checkout present,
    `additionalDirectories` wired).

### E. Scaffold/template (create-gco-app)
11. Drop `docs/` skeleton; ship `additionalDirectories` / Codex sandbox root for `../gco-wiki`; session-start check
    that the wiki checkout exists (clone-if-missing via portfolio map).
12. Update `AGENTS.md`/`CLAUDE.md` MCP-unavailable fallback (currently points at project `docs/INDEX.md`).
13. **Project identity (decided)**: add `name` field to `.gco.spec.json` as the source of truth for the
    cwd → wiki-section mapping; directory-name convention (`~/Code/gco/<name>` ↔ wiki `<name>/`) as fallback when no spec
    exists (wiki repo itself, devkit). gco-doctor validates the named wiki section exists. Opportunistic: consolidate
    the 4-file MCP registration duplication.

### F. Content updates + drift fixes (fold into migration)
14. Rewrite `rules/documentation.md` and `overview/local-dev-mcp.md` for the wiki model — **fixes existing drift**:
    both still describe the legacy `docs/{core,product}/` layout the scanner rejects.
15. Fix `overview/assistant-adapters.md` symlink direction (says "AGENTS.md symlink to CLAUDE.md"; reality is
    `CLAUDE.md -> AGENTS.md`).
16. Update `rules/ai/workflow.md` doc-maintenance step: wiki write path, what-goes-where line, link-don't-restate.
17. Optional guardrail: strengthen Claude-side Stop hook (non-blocking `echo` today; Codex hard-blocks with exit 2).

Sequencing: A → B/C in parallel → D/E → F rides along with A/C. No backward compatibility: existing scaffolded
projects migrate by clean break.

## 4. VPS-era notes

- Provisioning clones wiki + target project repo from the portfolio map; `git pull` on cadence.
- Auto-memory is machine-local — the wiki is the only cross-box knowledge channel; later add an explicit "promote
  session learnings into the wiki" workflow step.
- Watch-triggers for revisiting: sustained wiki push contention from parallel agents (esp. planning-progress
  commits, §3.B.7) → move high-churn sections back toward project repos or add a serving layer (§7).

## 5. Remaining open decisions

1. **Catalog relevance filtering**: at small portfolio size, list every wiki section (cheap one-liners). A
   `.gco.spec.json` dependencies field (e.g. `"dependsOn": ["iam", "billing"]`) becomes useful later for catalog
   filtering + VPS provisioning closure + integration-doc checks. Deferred until catalog noise or provisioning needs
   it.
2. **Wiki-internal structure details**: whether `_scope.md`/frontmatter schema carries over unchanged; INDEX.md
   curation rules at portfolio scale.

## 6. Rationale (condensed)

Wiki-hub chosen over the initially-recommended federated design because: (a) near-zero serving-layer complexity —
single root, no N-source refactor; (b) discovery/browsing/cross-links trivial in one tree for humans and agents;
(c) VPS provisioning is two clones; (d) the exit is cheap — if drift or scale bites, moving product docs into owning
repos is a contained evolution, not a rewrite. Drift risk on descriptive docs (the hub's structural weakness) is
bounded by the link-don't-restate rule + mechanical freshness checks. Committed planning state moves to the wiki by
explicit choice (§3.B.7); the ephemeral execution cache was never committed anywhere.

## 7. Considered alternatives (record)

| Option | Why not (now) | Revisit when |
|---|---|---|
| Federated: docs-with-code + registry + N-source gco-mcp | Refactor + registry machinery bought drift-control the wiki gets ~90% of via guardrails | Wiki drift/scale pain despite checks; many components with volatile interfaces |
| Versioned npm doc packages per product | Publish lag violates always-latest; semver mismatch for live-service docs | Consumers need pinned contract views |
| Hosted/remote central MCP | Network dependency per read; auth/availability; aggregator tooling immature (Q1-2026) | VPS fleet sync pain; docs need serving where clones can't exist |
| Git submodules/subtrees | Pinning + two-repo commit choreography for a one-person team | — |
| Backstage/TechDocs, monorepo, RAG indexing | Wrong scale / solves already-solved problems (index-first live reads beat RAG for curated corpora) | 30+ engineers / external doc consumers |

## 8. References

- Internal audit (2026-07-06): gco-mcp architecture, corpus governance, template/hooks — session exploration reports.
- arXiv:2602.11988 — human-written terse context helps (~4%), auto-generated bulk hurts (−3%): keep the lean guard.
- Cursor semsearch data; Claude Code no-RAG architecture — index-first live reads for curated corpora.
- Chroma "Context Rot" (2025) — small independently-fetchable files over long coherent documents.
- `.claude/rules/` symlink support (officially documented) — noted fallback distribution channel, not adopted.
