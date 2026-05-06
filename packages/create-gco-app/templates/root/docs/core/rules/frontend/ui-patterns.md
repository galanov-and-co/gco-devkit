---
description: "Frontend UI patterns for layout, navigation, and interaction"
---
# Frontend UI Patterns

**Last Updated:** 2026-03-26

---

## 1. Design Language

Project-specific aesthetic direction is defined in `docs/product/rules/frontend-aesthetics.md`. The patterns below
define structural conventions (layout, spacing, component composition) that apply regardless of aesthetic direction.

Implement aesthetic direction through `frontend/src/styles/global.css` tokens and DaisyUI theme mapping.

---

## 2. Card Containers

Standard card: `bg-base-100 rounded-box shadow-sm p-6`.

- Card header: `h2 text-base font-semibold mb-4`.
- Form grid inside card: `grid grid-cols-2 gap-4`.
- Filter bar: card-wrapped, `flex gap-3`.

---

## 3. Typography Hierarchy

| Role            | Classes                                                            |
|-----------------|--------------------------------------------------------------------|
| Page title      | `text-2xl font-semibold`                                           |
| Section heading | `text-base font-semibold`                                          |
| Form label      | `text-sm text-base-content/70 mb-1 block`                          |
| Helper text     | `text-sm text-base-content/50`                                     |
| Table header    | `text-xs font-medium uppercase tracking-wide text-base-content/50` |

---

## 4. Common Component Patterns

| Component         | Classes                                                                                                | Notes                                                                                                                             |
|-------------------|--------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------|
| Button (primary)  | `btn btn-primary`                                                                                      | Radius from theme                                                                                                                 |
| Button (ghost)    | `btn btn-ghost`                                                                                        |                                                                                                                                   |
| Input             | `input input-bordered`                                                                                 | Radius from theme                                                                                                                 |
| Select            | `select select-bordered`                                                                               | Radius from theme                                                                                                                 |
| Badge (status)    | `badge badge-soft badge-sm` + color variant                                                            | Soft style; use `badge-info`, `badge-primary`, `badge-secondary`, `badge-accent`, `badge-success`, `badge-warning`, `badge-error` |
| Avatar            | `w-8 h-8 rounded-full bg-primary/10 text-primary flex items-center justify-center text-sm font-medium` |                                                                                                                                   |
| Table row hover   | `hover:bg-base-200/30 transition-colors cursor-pointer`                                                |                                                                                                                                   |
| Nav item (active) | `bg-primary/10 text-primary font-medium rounded-field`                                                 |                                                                                                                                   |

---

## 5. Color Usage

| Purpose                | Token / Class          |
|------------------------|------------------------|
| Primary tint surface   | `bg-primary/10`        |
| Muted text (secondary) | `text-base-content/50` |
| Muted text (tertiary)  | `text-base-content/70` |
| Borders                | `border-base-200`      |
| Background wash        | `bg-base-200/30`       |
| Card background        | `bg-base-100`          |

**Module accent colors**: Each domain module can have an accent color token defined in `@theme` (e.g.,
`--color-module-users`, `--color-module-orders`). Use Tailwind opacity modifier syntax at usage sites:

| Purpose                      | Example Class           |
|------------------------------|-------------------------|
| Active nav item background   | `bg-module-users/10`    |
| Active nav item text         | `text-module-users`     |
| Active nav item left border  | `border-l-module-users` |
| Module switcher accent strip | `bg-module-orders`      |

The `accentColor` field in a module definition stores the token suffix (e.g., `'module-users'`). Define accent color
tokens in `src/styles/global.css` under `@theme`.

---

## 6. Spacing Conventions

- Card padding: `p-5` to `p-6`.
- Section gaps: `gap-4` to `gap-6`.
- Main content padding: `p-6`.
- Label-to-input spacing: `mb-1`.

---

## 7. DaisyUI Semantic Radius Classes

Use DaisyUI semantic radius utilities (`rounded-box`, `rounded-field`, `rounded-selector`) instead of fixed Tailwind
radius classes on DaisyUI components. These map to theme variables and stay in sync automatically.

| Utility            | Maps to             | Value     | Use for                  |
|--------------------|---------------------|-----------|--------------------------|
| `rounded-box`      | `--radius-box`      | `1rem`    | Cards, modals, alerts    |
| `rounded-field`    | `--radius-field`    | `0.75rem` | Buttons, inputs, selects |
| `rounded-selector` | `--radius-selector` | `2rem`    | Badges, checkboxes       |

---

## 8. Animation Review Criteria

Review animation changes against these criteria:

1. **Existence**: animation must fire and final state must match expected UI state.
2. **Smoothness**: transitions must not show visible jumps, stutters, or frame drops.
3. **Easing**: easing curve must match interaction intent (ease-in-out for most UI transitions, linear for progress).
4. **Timing**: duration ranges should match interaction class:
    - micro-interactions: `150-300ms`
    - page or layout transitions: `300-500ms`
    - multi-element choreography: `500-1000ms`
5. **Intermediate states**: no overlap, clipping, layout shift, or z-index artifacts during motion.
6. **Performance**: prefer `transform` and `opacity`; avoid animating `top`, `left`, `width`, or `height`.
7. **Reduced motion**: provide usable behavior under `prefers-reduced-motion`.

---

## 9. Design Anti-Patterns

Avoid these generic defaults:

- **Typography**: Don't default to Inter, Roboto, Arial, or system font stacks as the sole typeface. Use at least one
  distinctive font. Prefer weight extremes (200/300 and 700/800) over safe middle weights (400/500).
- **Color**: Don't default to purple-on-white or evenly-distributed pastel palettes. Commit to a dominant color with
  sharp accent contrast.
- **Backgrounds**: Don't use flat solid backgrounds for hero/feature sections. Consider gradient layering, subtle
  patterns, or atmospheric depth.
- **Overall**: Commit to a specific design direction. Do not produce generic output that could belong to any product.

These are baseline floors. Project aesthetics guide (`docs/product/rules/frontend-aesthetics.md`) provides the
specific direction. The `frontend-design` skill provides comprehensive creative guidance for substantial UI work.
