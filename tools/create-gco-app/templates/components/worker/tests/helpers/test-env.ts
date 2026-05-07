/**
 * Shared test utilities for all module tests.
 * Provides migration setup and a common env factory for the test D1 instance.
 */
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

import type { Env } from '@/env';

/**
 * Applies all D1 migrations to a database using the official
 * `readD1Migrations` + `applyD1Migrations` pipeline.
 *
 * Migrations are read at vitest config time (Node.js context) via
 * `readD1Migrations` and passed into the worker runtime as
 * `TEST_MIGRATIONS` via miniflare bindings. This function applies them
 * at worker runtime using `applyD1Migrations` from `cloudflare:test`.
 */
export async function applyMigrations(db: D1Database): Promise<void> {
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
}

/**
 * Creates a test env object for use in unit and integration tests.
 * Accepts the `DB` binding from `cloudflare:workers` and merges any overrides.
 *
 * Add project-specific secrets to `overrides` as needed.
 */
export function makeTestEnv(testEnv: { DB: D1Database }, overrides: Partial<Env> = {}): Env {
  return {
    ...testEnv,
    ...overrides,
  };
}
