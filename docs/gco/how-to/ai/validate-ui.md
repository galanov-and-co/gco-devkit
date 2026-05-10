---
description: "Visual validation of new or changed UI — verify layout, styling, responsiveness, and aesthetics using screenshots, console checks, and journey walking"
---

# Validate UI

**Last Updated:** 2026-04-02
**Rule:** [UI Patterns](../../rules/frontend/ui-patterns.md) | Aesthetics — load via `docs(["rules/frontend-aesthetics.md"])` if defined in the project corpus

---

## When to Use

- **Mandatory**: after UI-affecting code changes (pages, layouts, components, styling, theme)
- **On demand**: when asked to see how a page looks
- **Debugging**: when investigating visual or rendering issues
- **Journey validation**: when validating end-to-end user flows

## Workflow

### 1. Determine Target

- URL path (e.g., `/dashboard`): validate that page
- Journey description (e.g., "login flow"): plan navigation steps
- Auto-detect from git changes: map changed files to URL routes

### 2. Ensure Dev Stack Is Running

Start the dev stack if not already up and verify it is reachable before proceeding:

```bash
pnpm stack:up -- -d
grep HOST_PORT .env 2>/dev/null || echo "HOST_PORT=3000"
curl -sf http://localhost:<HOST_PORT>/ > /dev/null || echo "Stack NOT reachable — check pnpm stack:logs"
```

See `how-to/dev-stack.md` for troubleshooting. Frontend at `http://localhost:<HOST_PORT>/`.

### 3. Screenshot and Inspect

```bash
playwright-cli open http://localhost:<HOST_PORT>/
playwright-cli goto <target-url>
playwright-cli screenshot --filename=.visual-validation/<descriptive-name>.png
playwright-cli console error
playwright-cli console warning
```

Read each screenshot carefully. Divide the screen into regions (header, main content, sidebar, footer, etc.)
and inspect **each region individually** before making an overall judgment.

**Phase A — Element-by-Element Scan** (per region):

| Check               | What to look for                                                                  |
|---------------------|-----------------------------------------------------------------------------------|
| Text readability    | Cut off, overlapping other elements, or invisible (same color as background)      |
| Container integrity | Collapsed to zero height, overflowing viewport, content spilling outside bounds   |
| Image/icon loading  | Broken placeholders, missing icons, alt text showing instead of image             |
| Alignment           | Same-row elements misaligned vertically; columns not lining up                    |
| Spacing             | Touching edges with no padding; inconsistent gaps between sibling elements        |
| Interactive states  | Buttons/links distinguishable from static text; disabled states visually distinct |

**Phase B — Cross-Region Consistency:**

| Check                  | What to look for                                                                                                                     |
|------------------------|--------------------------------------------------------------------------------------------------------------------------------------|
| Heading hierarchy      | One `h1` per page; headings descend in visual size h1 > h2 > h3                                                                      |
| Spacing consistency    | Same-level sections use same gap; card padding is uniform                                                                            |
| Color consistency      | No one-off hardcoded colors breaking the token palette (ref: [ui-patterns.md §5](../../rules/frontend/ui-patterns.md#5-color-usage)) |
| Typography consistency | Same role uses same classes across the page (ref: [ui-patterns.md §3](../../rules/frontend/ui-patterns.md#3-typography-hierarchy))   |
| Empty/loading states   | Blank areas have explicit empty-state messaging or skeleton, not just whitespace                                                     |

**Console check:**

```bash
playwright-cli console error
playwright-cli console warning
```

Any console error is a FAIL unless it is a known, pre-existing issue unrelated to the current change.

### 4. Aesthetics Assessment

Load `docs/product/rules/frontend-aesthetics.md`. If Configuration Status is `unconfigured`, note
"Aesthetics: unconfigured — skipped" in the report and skip to Step 5.

**Design direction compliance** — compare screenshot against the aesthetics contract:

| Field                | Validation question                                                                  |
|----------------------|--------------------------------------------------------------------------------------|
| Brand Adjectives     | Does the page feel like the listed adjectives? Identify any contradicting element.   |
| Typography Direction | Are specified fonts and weight pairings visible? Any fallback/system font rendering? |
| Color System         | Is the dominant color actually dominant? Does the accent appear where expected?      |
| Surface/Background   | Do surfaces match the described treatment (gradient, texture, depth)?                |

**Anti-pattern scan** — check against [ui-patterns.md §9](../../rules/frontend/ui-patterns.md#9-design-anti-patterns):

- Generic system fonts as sole typeface
- Flat solid backgrounds on hero/feature sections
- Evenly-distributed pastel palette with no dominant color
- All-medium typography weights (400/500), no weight contrast

### 5. Auto-Fix Protocol

Classify each finding from Steps 3–4:

| Category | Scope                                                                | Examples                                                                                   | Action                                                |
|----------|----------------------------------------------------------------------|--------------------------------------------------------------------------------------------|-------------------------------------------------------|
| Minor    | Single-property fix, no design judgment                              | Padding off by one step, margin inconsistency, missing `rounded-box`, misaligned flex item | Auto-fix, note in report                              |
| Major    | Visual identity, layout structure, color scheme, or component choice | Wrong font family, missing hero gradient, color palette mismatch, layout restructure       | Report finding + propose fix, wait for user alignment |

**Auto-fix procedure:** apply fix → re-screenshot → verify no regressions → log in report (what, where, before/after).

**Hard cap:** max 3 auto-fixes per validation cycle. If more than 3 minor issues found, treat as systemic → escalate as
major.

### 6. Interactive Journey Walking

For journey validation with multi-step flows:

```bash
playwright-cli snapshot                    # Get DOM element refs
playwright-cli click <element-ref>         # Interact
playwright-cli fill <element-ref> "value"  # Fill inputs
playwright-cli screenshot --filename=.visual-validation/<step-name>.png
```

Screenshot after each step. Verify state transitions.

### 7. Report

```markdown
### Visual Validation Report

**Target**: [page/flow]
**Result**: PASS | FAIL
**Aesthetics**: PASS | FAIL | unconfigured

**Functional Findings:**

- [issue or "None"]

**Aesthetics Findings:**

- [finding or "None" or "Skipped — aesthetics unconfigured"]

**Auto-Fixes Applied:**

- [file:change description] — before: [value], after: [value]
- or "None"

**Escalated (needs user alignment):**

- [description + proposed fix, or "None"]

**Artifacts:**

- [.visual-validation/... paths]
```

### 8. Cleanup

```bash
playwright-cli close
pnpm stack:down
```

## Constraints

- Store artifacts in `.visual-validation/` (gitignored)
- Max 3 fix-revalidation cycles before escalating
- Check both desktop and mobile viewports when the journey specifies "both"
- Load `frontend-aesthetics.md` and check `ui-patterns.md` §9 anti-patterns during aesthetics assessment
- Auto-fix only minor issues (single-property, no design judgment). Escalate after 3 auto-fixes in one cycle.
