---
description: "Visual validation of new or updated animation — verify timing, transitions, motion quality, and aesthetics using before/after screenshots or video frame analysis"
---

# Validate Animation

**Last Updated:** 2026-04-02
**Rule:** [UI Patterns](../../rules/frontend/ui-patterns.md) | Aesthetics — load via `docs(["rules/frontend-aesthetics.md"])` if defined in the project corpus

---

## When to Use

- Animation behavior changed (CSS transitions, keyframes, JS motion)
- User reports animation jank, wrong timing, or broken easing
- Review requires intermediate-state verification

For non-animation visual validation, use the UI validation procedure instead.

## Tier Selection

Default to **Tier 1**. Escalate to **Tier 2** when:

- Multi-element or choreographed animation
- Timing/easing quality is a core acceptance criterion
- Intermediate-state defects are suspected
- Prior Tier 1 review is inconclusive

## Tier 1: Before/After Screenshots

1. Start dev stack: `pnpm stack:up -- -d`
2. Navigate to target page
3. Capture initial state, trigger animation, capture final state

```bash
playwright-cli screenshot --filename=.visual-validation/animation-before.png
playwright-cli click <element-ref>
playwright-cli screenshot --filename=.visual-validation/animation-after.png
playwright-cli console error
```

Verify:

- Animation fires, and the final state is correct, no console errors
- Motion feels polished — no jarring starts/stops, appropriate easing for the interaction type
- Animated elements maintain visual consistency with surrounding static elements (no style drift)

## Tier 2: Video + Frame Extraction

Record and extract frames:

```bash
# Full-page video (positional animations, multi-element choreography)
pnpm capture:animation \
  --url http://localhost:<HOST_PORT><target-url> \
  --trigger "<css-selector>" \
  --duration <ms> \
  --fps 5 \
  --output .visual-validation/animation

# Element-focused (appearance animations on a single element)
pnpm capture:animation \
  --url http://localhost:<HOST_PORT><target-url> \
  --trigger "<css-selector>" \
  --focus-selector "<animated-element>" \
  --duration <ms> \
  --fps 10 \
  --output .visual-validation/animation
```

**Mode selection:**

- Full-page: positional animations, spatial context matters
- Focus-selector: appearance animations (scale, opacity, color) on single element

Evaluate frame sequence for: existence, smoothness, easing, timing, intermediate states, performance
(prefer `transform`/`opacity`), reduced motion support.

Additionally check:

- Motion feels polished and intentional — no default browser transitions or mechanical feel
- Animation fits the page's overall visual tone (no jarring contrast with surrounding static elements)
- Easing matches interaction intent (ease-in-out for UI transitions, linear only for progress indicators)

## Aesthetics Assessment

Load `docs/product/rules/frontend-aesthetics.md`. If Configuration Status is `unconfigured`, note
"Aesthetics: unconfigured — skipped" in the report and skip to Auto-Fix Protocol.

| Check          | Validation question                                                                                                                        |
|----------------|--------------------------------------------------------------------------------------------------------------------------------------------|
| Motion Tone    | Does animation style match the Motion Tone from the aesthetics contract?                                                                   |
| Brand Feel     | Timing/easing consistent with brand adjectives (e.g., "bold" = snappy, "warm" = gentle)?                                                   |
| Anti-patterns  | No default browser transitions on interactive elements; no linear easing on UI interactions; no jarring motion contradicting the page feel |
| Visual harmony | Animation complements the page's overall aesthetic — doesn't feel bolted on                                                                |

## Auto-Fix Protocol

Classify each finding:

| Category | Examples                                                                                    | Action                                                |
|----------|---------------------------------------------------------------------------------------------|-------------------------------------------------------|
| Minor    | Duration off by one timing class, missing easing function, `prefers-reduced-motion` not set | Auto-fix, note in report                              |
| Major    | Wrong animation style for the brand, choreography redesign, adding new animations           | Report finding + propose fix, wait for user alignment |

**Auto-fix procedure:** apply fix → re-capture → verify no regressions → log in report.

**Hard cap:** max 3 auto-fixes per validation cycle. More than 3 = systemic → escalate.

## Report Format

```markdown
### Animation Validation Report

**Target**: [page/flow]
**Tier Used**: Tier 1 | Tier 2
**Result**: PASS | FAIL
**Aesthetics**: PASS | FAIL | unconfigured

**Motion Quality Findings:**

- [issue or "None"]

**Aesthetics Findings:**

- [finding or "None" or "Skipped — aesthetics unconfigured"]

**Auto-Fixes Applied:**

- [file:change description] — before: [value], after: [value]
- or "None"

**Escalated (needs user alignment):**

- [description + proposed fix, or "None"]
```

## Constraints

- Store artifacts in `.visual-validation/` (gitignored)
- Keep individual PNG frames, not montage filmstrips
- Max 3 fix cycles before escalating
- Load `frontend-aesthetics.md` for motion tone and brand direction during aesthetics assessment
- Auto-fix only minor issues (single-property, no design judgment). Escalate after 3 auto-fixes in one cycle.
