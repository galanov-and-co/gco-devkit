/**
 * The locale switcher's MOUNT GUARD and the string-coverage allowlist's
 * `locale-switcher` PRECONDITION are two implementations of one threshold. This
 * is the gate that keeps them one number.
 *
 * They live in different trees and neither can import the other: the guard is an
 * Eta condition evaluated by the scaffolder while rendering
 * `src/pages/<defaultLocale>/index.astro`, and the precondition is TypeScript
 * evaluated at sweep time inside the generated project. So the coupling is held
 * the way this repository already holds `locale-tag.ts` and `pseudo-locale.ts` —
 * by a gate, not by the type system.
 *
 * **What breaks without it.** The allowlist's endonym entry is excused from the
 * dead-entry check exactly when no switcher is mounted. Move the guard to
 * `> 2` — a plausible edit, "don't mount for two locales either" — and a
 * two-market project mounts nothing, emits no endonym, and its allowlist entry
 * is reported DEAD: `pnpm i18n:string-coverage` exits 1 on every such project,
 * with no gate anywhere naming the guard as the cause. The reverse edit is
 * quieter still: loosen the precondition and a genuinely dead entry is excused.
 *
 * Both numbers are read out of their own source rather than restated here, so a
 * test that passes cannot be describing a threshold neither file has.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGE_ROOT } from '../harness/devkit-root.js';

const FRONTEND_TEMPLATE = path.join(PACKAGE_ROOT, 'templates/components/frontend');

/** The page whose Eta conditions decide whether the switcher is rendered at all. */
const MOUNT_GUARD_FILE = 'src/pages/__defaultLocale__/index.astro.eta';

/** The module that decides whether an allowlist entry's precondition is met. */
const PRECONDITION_FILE = 'scripts/i18n/string-coverage.ts';

/** `<% if (it.userFacingLocales.length > N) { %>` — N captured. */
const MOUNT_GUARD = /it\.userFacingLocales\.length\s*>\s*(\d+)/g;

/** `input.userFacingLocales < M` — M captured. */
const PRECONDITION = /input\.userFacingLocales\s*<\s*(\d+)/g;

async function thresholds(file: string, pattern: RegExp): Promise<number[]> {
  const source = await readFile(path.join(FRONTEND_TEMPLATE, file), 'utf-8');
  return [...source.matchAll(pattern)].map((match) => Number(match[1]));
}

describe('the switcher mount guard and the allowlist precondition', () => {
  it('agree on the threshold, both read from their own source', async () => {
    const guards = await thresholds(MOUNT_GUARD_FILE, MOUNT_GUARD);
    const preconditions = await thresholds(PRECONDITION_FILE, PRECONDITION);

    // DENOMINATORS. Either pattern silently matching nothing would leave the
    // comparison below reading two empty sets, or one empty and one not — and
    // an empty-set comparison is the failure this file exists to prevent
    // elsewhere.
    expect(
      guards.length,
      `no \`it.userFacingLocales.length > N\` guard in ${MOUNT_GUARD_FILE} — the mount guard moved ` +
        'or was rewritten, and this gate can no longer see it',
    ).toBeGreaterThan(0);
    expect(
      preconditions.length,
      `no \`input.userFacingLocales < M\` test in ${PRECONDITION_FILE} — the precondition moved or ` +
        'was rewritten, and this gate can no longer see it',
    ).toBeGreaterThan(0);

    // The page renders the switcher in two places (the import and the mount) and
    // both must gate on the same number, or the component is imported and never
    // shown — or shown and never imported.
    expect(new Set(guards).size, `${MOUNT_GUARD_FILE} gates on more than one threshold`).toBe(1);
    expect(new Set(preconditions).size, `${PRECONDITION_FILE} tests more than one threshold`).toBe(
      1,
    );

    // THE PIN. "Mounted" is `count > N`; "precondition unmet" is `count < M`.
    // They are complements, so M must be N + 1 — at N + 1 locales the switcher
    // mounts and the entry is expected to match; at N it does not and the entry
    // is excused.
    const [mountsAbove] = guards;
    const [unmetBelow] = preconditions;
    expect(
      unmetBelow,
      `the switcher mounts above ${mountsAbove} user-facing locale(s), so an allowlist entry ` +
        `requiring one is inapplicable below ${mountsAbove! + 1} — found ${unmetBelow}. Moving one ` +
        'of these without the other makes `pnpm i18n:string-coverage` fail on projects where the ' +
        'switcher is absent, or excuse a genuinely dead entry where it is present.',
    ).toBe(mountsAbove! + 1);
  });
});
