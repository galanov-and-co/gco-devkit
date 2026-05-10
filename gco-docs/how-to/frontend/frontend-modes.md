---
description: "How to switch between static-only and server-side rendering (SSR) frontend modes"
---

# Frontend Modes How-To

**Last Updated:** 2026-03-28
**Overview:** [Frontend Modes Overview](../../overview/frontend/frontend-modes.md)

---

## How to Switch Modes

```bash
pnpm mode:static   # Switch to static mode (default)
pnpm mode:ssr      # Switch to SSR Workers mode
```

Both commands run `scripts/switch-frontend-mode.ts` which executes a safe 7-step sequence:

1. Install new dependencies
2. Remove old dependencies
3. Swap `src/config/frontend-mode.ts` re-export
4. Generate the correct OG route wrapper in `src/pages/og/` with generated-file header
5. Create/remove `wrangler.toml` from template
6. Create/remove `public/.assetsignore`
7. Update `package.json` `preview`/`deploy` scripts

The script is idempotent — running it when already in the target mode completes without error.
