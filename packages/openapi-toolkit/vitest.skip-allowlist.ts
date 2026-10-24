/**
 * The single declaration of which skipped tests are legitimate, shared by every
 * config that arms `NoUnexpectedSkips` — the default config (`vitest.config.ts`,
 * which `test:watch` and a bare `vitest` reach) and `vitest.integration.config.ts`
 * (`test:integration`, and therefore `test`, `test:all` and `quality:local`, the
 * path CI runs since gco-devkit#239). Declaring it twice is how the two paths
 * drift; before this module the gate was armed on the default config alone.
 *
 * `client-codegen.integration.test.ts`'s `describe.skipIf(!OPENAPI_DIST_AVAILABLE)`
 * legitimately skips its 11 env-gated tests when the consuming project's openapi
 * dist is absent — the case in gco-devkit itself. Keyed on file AND fullName so a
 * future, un-gated skip in that same file still fails the run.
 */
export const ALLOWED_SKIPS = [
  {
    file: '**/client-codegen.integration.test.ts',
    fullName: 'client codegen integration — generated files*',
  },
];
