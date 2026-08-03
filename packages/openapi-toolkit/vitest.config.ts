import { NoUnexpectedSkips } from "@galanov-and-co/vitest-no-skips";
import { defineConfig } from "vitest/config";

// The bare `vitest run` (`test` script) uses vitest's default glob. This config
// only adds the skip-gate reporter — it deliberately omits `include` so the
// exact set of files that run is unchanged (see phase-3-skip-gate.md).
//
// Allowlist: `client-codegen.integration.test.ts`'s `describe.skipIf(
// !OPENAPI_DIST_AVAILABLE)` legitimately skips 11 env-gated tests when the
// consuming project's openapi dist is absent (the case in gco-devkit itself).
// Keyed on file AND fullName so a future, un-gated skip in that same file
// still fails the run.
export default defineConfig({
  test: {
    reporters: [
      "default",
      new NoUnexpectedSkips({
        allow: [
          {
            file: "**/client-codegen.integration.test.ts",
            fullName: "client codegen integration — generated files*",
          },
        ],
      }),
    ],
  },
});
