/**
 * The single declaration of which skipped tests are legitimate, shared by every
 * config that arms `NoUnexpectedSkips` — the root config (the bare `vitest run`
 * CI executes) and `vitest.integration.config.ts` (`test:integration`, and
 * therefore `test:all` and `quality:local`). Declaring it twice is how the two
 * paths drift; before this module the gate was armed on the CI path alone.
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
