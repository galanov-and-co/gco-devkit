---
description: "Styling architecture with DaisyUI, Tailwind, and design tokens"
---
# Styling Overview

**Last Updated:** 2026-02-13
**Rule:** [Styling Rules](../../rules/frontend/styling.md)

---

## CSS Build Pipeline

All CSS compilation and minification is routed through Astro/Vite with LightningCSS and Tailwind:

- **Astro + Vite** handle CSS transforms (`transformer`, `cssMinify`)
- **Browserslist** resolves the Baseline target for cross-browser compatibility
- **Tailwind v4** registers as a Vite plugin and provides utility-first CSS generation
- **LightningCSS** performs minification and syntax lowering for the target browsers

Source: `frontend/astro.config.ts`

