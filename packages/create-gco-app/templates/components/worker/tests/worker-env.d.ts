/// <reference types="@cloudflare/vitest-pool-workers/types" />

/**
 * Type augmentation for Cloudflare Worker environment bindings in tests.
 *
 * Extends the `Cloudflare.Env` namespace to declare bindings that miniflare
 * provides during tests, matching the wrangler.toml config and miniflare
 * bindings in vitest config files.
 */
declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- import() required to keep this file as a global script
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
  }
}
