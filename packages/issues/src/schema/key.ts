// The `key` layer (D14): the identifier code references, beside the display `name` GitHub's
// UI owns.
//
// A key is derived from the name unless the schema states one: lowercase, every run of
// non-alphanumerics collapsed to one `-`, and a leading or trailing `-` trimmed.
// `In Progress` → `in-progress`, `autorelease: pending` → `autorelease-pending`. A display
// rename is then a `name` edit and a by-hand GitHub change, with no code diff anywhere.

/** What every key must look like — the JSON Schema enforces the same pattern. */
export const KEY_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * The key a display name derives to. A letter or digit is ANY letter or digit, so `Größe`
 * derives `größe` rather than silently losing two letters to `gr-e`. The result may not match
 * `KEY_PATTERN` — `2FA` derives `2fa`, `Größe` derives `größe`, `🚀` derives the empty string —
 * and the loader refuses such an entry unless it states an explicit `key`.
 */
export function deriveKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/** An entry's key: the explicit one when the schema states it, otherwise the derived one. */
export function keyOf(entry: { name: string; key?: string | undefined }): string {
  return entry.key ?? deriveKey(entry.name);
}
