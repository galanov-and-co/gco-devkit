/**
 * The two `DEFAULT_I18N` copies must agree, by VALUE.
 *
 * No step in the en-XA plan edits either copy — but the dependency between them
 * is standing, and nothing reported it. `isTemplateDefault`
 * (`src/rules/i18n.ts`) compares a project's declaration against THIS package's
 * copy, and its sole consumer, `compareSurface`, uses the answer to **suppress**
 * unwired-surface reports. So a drift between the scaffolder's default and the
 * doctor's changes suppression silently, in either direction:
 *
 *  - doctor's copy stale ⇒ a fresh scaffold's declaration no longer matches, and
 *    every unwired surface on a day-zero project is reported. Noise, but loud.
 *  - scaffolder's copy stale ⇒ a declaration that is NOT the template default
 *    matches, and real unwired surfaces are suppressed on projects that have
 *    them. Silent, and the failure mode this gate exists for.
 *
 * A VALUE comparison rather than a byte one: the two live in files with
 * different neighbours (`gco-doctor/src/manifest.ts`, `create-gco-app`'s
 * `src/manifest/read.ts`), so there is no whole-file comparison to make. What
 * must agree is the declaration, not the prose around it.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_I18N as OURS } from '../src/manifest.js';
import { DEFAULT_I18N as THEIRS } from '../../create-gco-app/src/manifest/read.js';

describe('DEFAULT_I18N — one default, two copies', () => {
  it('matches create-gco-app’s copy', () => {
    // Denominator: two empty declarations would compare equal and prove nothing.
    expect(OURS.locales.length).toBeGreaterThan(0);
    expect(OURS.defaultLocale.length).toBeGreaterThan(0);

    expect(
      OURS,
      'gco-doctor’s DEFAULT_I18N no longer matches create-gco-app’s. ' +
        '`isTemplateDefault` suppresses unwired-surface reports on a declaration ' +
        'that equals this one, so a drift changes what the doctor reports on ' +
        'every project — in either direction, and with nothing else to say so.',
    ).toEqual(THEIRS);
  });

  it('is the declaration a fresh scaffold emits, ordered', () => {
    // Order is part of the value: `isTemplateDefault` compares index by index.
    expect(OURS.locales).toEqual(THEIRS.locales);
    expect(OURS.locales.includes(OURS.defaultLocale)).toBe(true);
  });
});
