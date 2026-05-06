---
description: "Frontend styling rules for DaisyUI, Tailwind, and design tokens"
---
# Frontend Styling Rules

**Last Updated:** 2026-03-26
**Overview:** [Styling Overview](../../overview/frontend/styling.md) — CSS toolchain, build pipeline, token architecture

---

## 1. Build Pipeline and CSS Toolchain

Route all CSS compilation and minification through Astro/Vite with LightningCSS and Tailwind.

Source `frontend/astro.config.ts`

---

## 2. Token and Theme Source of Truth

Define tokens once in `@theme` and consume those tokens from Tailwind utilities, CSS variables, and DaisyUI theme
config.

Source `frontend/src/styles/global.css`

For project-specific aesthetics direction, use `docs/product/rules/frontend-aesthetics.md` as the intent source and
implement that direction through `frontend/src/styles/global.css` tokens and DaisyUI theme mapping.

Structure of `global.css` (in order):

1. **Tailwind import and source scanning** (`@import`, `@source`) — Tailwind scans source files for utility classes
2. **Design token definitions** (`@theme`) — central location for all design values (colors, spacing, typography)
3. **DaisyUI component configuration** (`@plugin 'daisyui'`) — controls which DaisyUI components are available
4. **DaisyUI theme mapping** (`@plugin "daisyui/theme"`) — maps DaisyUI theme colors to project tokens using
   `theme(--token-name)`

- Add or change design values only in `frontend/src/styles/global.css` `@theme`.
- Keep DaisyUI colors mapped with `theme(--token-name)` to prevent token drift.
- Keep DaisyUI `include` scoped to components used by the project to control CSS size.

---

## 3. Plain CSS Styling Boundaries

Prefer DaisyUI theme customization and Tailwind utility classes. Only if necessary, use plain CSS following the
guidelines below for where it belongs.

Use the narrowest styling scope that satisfies reuse needs.

| Scope                  | Location                          | When to Use                                          |
|------------------------|-----------------------------------|------------------------------------------------------|
| Component-local        | `<style>` block in `.astro` files | Default for any component-specific styling           |
| Cross-framework shared | `*.module.css` files              | When React and Astro components need the same styles |
| Global baseline        | `src/styles/global.css`           | Shared tokens, resets, and base styles only          |

- Default to scoped `<style>` blocks in `.astro` components.
- Use CSS Modules only for cross-framework sharing or explicit class isolation requirements.
- Promote styles to shared utilities only after reuse appears in 3+ components.

---

## 4. CSS Authoring and Lint Enforcement

Use modern CSS primitives and let Stylelint enforce compatibility and consistency.

- Tailwind/DaisyUI at-rule allowances
- Token-only value enforcement (`scale-unlimited/declaration-strict-value`)
- Logical property enforcement (`csstools/use-logical`)
- Unsupported browser feature checks (`plugin/no-unsupported-browser-features`)

Source `frontend/.stylelintrc.json`. Run command `pnpm run lint:css`

For plain CSS (only use if DaisyUI/Tailwind utility classes are not an option)

- Prefer native nesting, container queries, cascade layers, logical properties, and `@supports` patterns.
- Keep selector specificity low with `:where()` / `:is()` when state matching allows it.
- Do not use CSS `@import`; this is blocked by `at-rule-disallowed-list` in `frontend/.stylelintrc.json`.

---

## 5. CSS Performance and Delivery Controls

Enforce CSS size budgets and route-level delivery boundaries in local checks and CI.

Run command `pnpm run performance:build:budgets` (see [performance.md](performance.md) for more details)
