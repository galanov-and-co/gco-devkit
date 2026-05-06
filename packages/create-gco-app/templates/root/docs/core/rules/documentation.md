---
description: "Documentation structure, layers, authoring standards, and maintenance rules"
---

# Documentation Rules

**Last Updated:** 2026-03-30
**How-To:** [Update Docs](../how-to/ai/update-docs.md) — procedure for updating docs after code changes

---

## 1. Documentation Layers

| Layer   | Location        | Purpose                                      | Synced with Template |
|---------|-----------------|----------------------------------------------|----------------------|
| Core    | `docs/core/`    | Template infrastructure: tech stack, tooling | Yes                  |
| Product | `docs/product/` | Project-specific behavior and conventions    | Never                |

---

## 2. Document Types

| Type     | Purpose                                     | Format                                 |
|----------|---------------------------------------------|----------------------------------------|
| Rule     | Prescriptive rules, constraints, thresholds | Numbered `## N.` sections, declarative |
| How-To   | Step-by-step procedures using repo tools    | Task-oriented headings, procedural     |
| Overview | Architecture, design, system descriptions   | Descriptive headings, explanatory      |

Paths: `docs/{core,product}/{rules,how-to,overview}/[scope/][topic].md`

---

## 3. AI Loading

- Core rules (`docs/core/rules/*.md`): always loaded
- Scope rules (`docs/core/rules/[scope]/*.md`): loaded per-agent
- Product rules (`docs/product/rules/*.md`): always loaded when present
- How-tos and overviews: loaded on-demand via cross-reference links

---

## 4. Lean Documentation Guard

**Default: do NOT create product documentation.** Only create a product doc when the behavior meets
the **significant behavior** threshold:

A behavior is "significant" when it has **all** of these properties:

1. **Non-obvious** — cannot be inferred by reading the code
2. **Cross-cutting** — affects multiple modules, services, or team conventions
3. **Stable** — unlikely to change within the next few iterations

**Do NOT create product docs for:**

- Standard CRUD operations or typical API endpoints
- Individual feature implementations with obvious behavior
- Patterns already covered by core rules (tech stack, code style, testing)
- Single-module behavior that is clear from the code itself
- Work-in-progress designs that are still evolving
- Anything that restates what the code already expresses

**When in doubt, do not create the doc.** Under-documentation is correctable; bloated docs are a maintenance burden
that actively harms discoverability.

**Choosing the type:** If the content describes step-by-step procedures, create a how-to.
If it describes architecture or design decisions, create an overview. If it prescribes rules
or constraints, add it to an existing rule file or create a new one.

---

## 5. Header Formats

### Rule Header

```markdown
# [Topic Name]

**Last Updated:** YYYY-MM-DD
**How-To:** [Topic How-To](../how-to/topic.md) — brief description  <- only if companion how-to exists
**Overview:** [Topic Overview](../overview/topic.md) — brief description  <- only if companion overview exists

---

## 1. [Rule Name]

[Declarative rule content]
```

### How-To Header

```markdown
# [Topic] How-To

**Last Updated:** YYYY-MM-DD
**Rule:** [Topic Rules](../rules/topic.md)  <- only if companion rule exists
**Overview:** [Topic Overview](../overview/topic.md)  <- only if companion overview exists

---

## [Task-Oriented Heading]

[Step-by-step procedural content]
```

### Overview Header

```markdown
# [Topic] Overview

**Last Updated:** YYYY-MM-DD
**Rule:** [Topic Rules](../rules/topic.md)  <- only if companion rule exists
**How-To:** [Topic How-To](../how-to/topic.md)  <- only if companion how-to exists

---

## [Descriptive Section Title]

[Architecture descriptions, design rationale, system maps, component explanations]
```

For scope-level docs at `docs/core/{type}/[scope]/[topic].md`, adjust relative paths accordingly
(e.g., `../../rules/[scope]/topic.md`).

Update "Last Updated" for significant content changes only (not typos/formatting).

---

## 6. Content Rules

### Rules Documents

Every sentence in a rule file must be a **directive** (do X), **constraint** (X must be Y), or **threshold** (X >= N).
If a sentence describes *how* something works or *why* a decision was made — it belongs in an overview.
If it describes *how to do* something step-by-step — it belongs in a how-to.

**Conciseness test**: Remove a sentence. If no constraint or directive is lost, the sentence was fluff — delete it.

**Must exclude from rules**:

- Background, context, or motivation ("We chose X because...")
- Descriptions of how a system works (overview content)
- Step-by-step procedures (how-to content)
- Restating behavior already codified in config files or linter configs — the config is the source of truth
- Transitional phrases, redundant restatements, hedging language

**Format preferences** (all documentation):

- Code snippets > prose explanations
- Tables > comparison paragraphs
- Bullet lists > paragraph sequences
- Terse fragments > full sentences when meaning is clear

### How-To Documents

Every section must be **task-oriented**: lead with the goal, then provide numbered steps, command tables,
or procedural instructions. Must answer "how do I accomplish X using the tools in this repo?"

**Must include**: commands, flags, step-by-step sequences, "when to use" guidance.

**Must exclude**: architecture explanations, design rationale (overview content).

### Overview Documents

Overviews describe **how systems work**: architecture, design decisions, component relationships, data flow.

**May include**: architecture diagrams, design rationale, component descriptions, trade-off analysis,
extended code examples, "entrypoint files for deep dive" references.

**Must exclude**: prescriptive rules (rule content), step-by-step procedures (how-to content).

---

## 7. Cross-Referencing

Use relative paths: `[git-workflow.md](./git-workflow.md#2-branch-naming)`

Single source of truth per concept — cross-reference instead of duplicating.

Bidirectional linking: if rule A references B, consider B -> A link.

---

## 8. Index Maintenance

When adding, removing, renaming, or moving any document, update `docs/INDEX.md` in the same change.

Update rules, how-tos, and overviews with code changes in the same PR.

---

## 9. Frontmatter

Every doc requires YAML frontmatter with a non-empty `description` field. The MCP catalog is built from these
descriptions — inaccurate descriptions mislead agents into skipping relevant docs or loading irrelevant ones.

---

## 10. Table of Contents

Include when: file exceeds 200 lines, has 8+ sections, or needs complex navigation.

Format: Markdown anchor links at top of file after header.

---

## 11. Code Snippets

Use proper syntax highlighting: ```bash, ```typescript, etc.

Keep focused: include only relevant code, omit obvious boilerplate, minimal comments.

Prefer minimal working examples over pseudocode. Inline examples over separate files.
