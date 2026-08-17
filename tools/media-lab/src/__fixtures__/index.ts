/**
 * Payload fixtures for the four outcome classes, plus the queue exchange bodies
 * they travel in.
 *
 * **Captured versus hand-authored.** Every fixture file carries a
 * `__provenance` object naming which it is, the source it was authored from,
 * and whether it is still awaiting a real capture (plan step 1.13, run during
 * the maintainer's live 1.16 session). The live session replaces the *body* of
 * a fixture and flips its `kind` and `awaitingCapture` — it never renames a
 * file and never changes a test, because the tests read the fixtures through
 * this loader and assert on the classification, not on the payload's shape.
 *
 * `__provenance` is stripped by `loadFixture`, so it can never leak into a
 * payload under test.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

/** How a fixture came to exist. Asserted by a test, so it cannot rot silently. */
export interface FixtureProvenance {
  kind: 'captured' | 'hand-authored';
  source: string;
  sourceUrl: string;
  verifiedOn: string;
  /** `true` while the payload is a stand-in for one the live session must capture. */
  awaitingCapture: boolean;
  /** The status code the fixture is served with, where it is an error body. */
  httpStatus?: number;
}

export const FIXTURE_NAMES = [
  'queue-submit',
  'queue-status-in-queue',
  'queue-status-completed',
  'result-ok',
  'result-multi-output',
  'error-refused',
  'error-rate-limited',
  'error-transport',
] as const;

export type FixtureName = (typeof FIXTURE_NAMES)[number];

const FIXTURE_DIR = import.meta.dirname;

function readFixture(name: FixtureName): Record<string, unknown> {
  const raw = readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8');
  return JSON.parse(raw) as Record<string, unknown>;
}

/** The fixture payload with its `__provenance` block removed. */
export function loadFixture(name: FixtureName): Record<string, unknown> {
  const { __provenance: _provenance, ...payload } = readFixture(name);
  return payload;
}

/**
 * The output URL a result fixture carries, read from the fixture rather than
 * repeated as a literal at the call site.
 *
 * A captured payload carries whatever URL fal really returned, so any literal
 * copy of it goes stale the moment a hand-authored fixture is replaced by a
 * real capture (step 1.13). Absorbing that here is the loader's job — the
 * classification assertions are about the outcome, not about the URL.
 */
export function fixtureOutputUrl(name: FixtureName = 'result-ok'): string {
  const images = loadFixture(name)['images'];
  const first = Array.isArray(images) ? (images[0] as Record<string, unknown> | undefined) : undefined;
  const url = first?.['url'];
  if (typeof url !== 'string') {
    throw new Error(`Fixture ${name} carries no images[0].url`);
  }
  return url;
}

/** The fixture's provenance block alone. */
export function loadProvenance(name: FixtureName): FixtureProvenance {
  const provenance = readFixture(name)['__provenance'];
  if (provenance === undefined) {
    throw new Error(`Fixture ${name} carries no __provenance block`);
  }
  return provenance as FixtureProvenance;
}
