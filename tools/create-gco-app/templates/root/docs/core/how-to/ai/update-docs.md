---
description: "After project update how to review changes and ensure documentation stays accurate and up to date"
---

# Update Documentation

**Last Updated:** 2026-03-30
**Rule:** [Documentation Rules](../../rules/documentation.md)

---

## When to Use

After code changes that affect documented behavior, patterns, or file paths.

## Workflow

### 1. Load Documentation Rules

Load `docs(["docs/core/rules/documentation.md"])` before making changes. Key rules to keep in mind:

- **Lean documentation guard** — do not create new docs unless the behavior is non-obvious, cross-cutting, and stable
- **Header formats** — companion doc links, Last Updated timestamps
- **Content rules** — rules are directives, how-tos are procedures, overviews are architecture

### 2. Accuracy Checklist

For each affected document, verify:

- Are documented patterns still accurate after the code changes?
- Are documented commands and file paths still valid?
- Are `description` fields in YAML frontmatter still accurate? (the MCP catalog is built from these)
- Are cross-references and companion doc links still valid? (rule <-> how-to <-> overview)
- Does `Last Updated` need updating? (significant content changes only, not typos)

### 3. Assess New Documentation Needs

Any new significant functionality or concept introduced to the project should be documented — choose the
type that fits: an **overview** for key concepts (lean, focused on quick understanding),
a **rule** for new constraints or conventions, or a **how-to** for new procedures.

Before creating any new doc, apply the lean documentation guard:

- Is the behavior **non-obvious** from reading the code?
- Is it **cross-cutting** across multiple modules?
- Is it **stable** enough to document?

If all three: create the doc in the appropriate type and layer (core/product).
If not: skip — the code is the documentation.

### 4. Update INDEX.md

If any docs were added, removed, renamed, or moved: update `docs/INDEX.md` in the same change.

## Report Format

```markdown
### Documentation Update Report

**Files updated:**
- [file]: [brief description of change]

**Frontmatter updated:**
- [file]: [old description] -> [new description]

**INDEX.md:** [updated / no changes needed]

**Gaps identified:**
- [areas needing new documentation, if any]
```

## Constraints

- Load documentation rules before making changes
- Update `docs/INDEX.md` when adding, removing, or moving documents
- Do not create docs that fail the lean documentation guard
- Do not create rules that restate what code already demonstrates — only for non-obvious cross-cutting patterns
