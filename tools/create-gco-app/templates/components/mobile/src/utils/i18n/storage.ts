/**
 * The language the person chose, kept on the device: one small JSON file in
 * the app's document directory. A language is a preference, not a secret
 * (mobile/security.md §1 covers session material), so no secure store.
 */
import type { Direction } from '@galanov-and-co/i18n/registry';
import { File, Paths } from 'expo-file-system';

export interface StoredLanguage {
  /** The chosen tag, from the picker or a `language/<tag>` link. */
  readonly language?: string;
  /**
   * The direction the app last restarted to reach. A second start that still
   * disagrees does not restart again, so a platform that ignores `forceRTL`
   * cannot trap the app in a loop.
   */
  readonly restartedFor?: Direction;
}

const file = (): File => new File(Paths.document, 'language.json');

/** What is stored, or nothing when the file is missing or unreadable. */
export function readStored(): StoredLanguage {
  try {
    const stored = file();
    if (!stored.exists) return {};
    const value: unknown = JSON.parse(stored.textSync());
    if (typeof value !== 'object' || value === null) return {};
    const { language, restartedFor } = value as Record<string, unknown>;
    return {
      ...(typeof language === 'string' ? { language } : {}),
      ...(restartedFor === 'ltr' || restartedFor === 'rtl' ? { restartedFor } : {}),
    };
  } catch {
    return {};
  }
}

/** Merge `change` into what is stored. */
export function writeStored(change: StoredLanguage): void {
  const stored = file();
  const next = { ...readStored(), ...change };
  if (!stored.exists) stored.create();
  stored.writeSync(JSON.stringify(next));
}
