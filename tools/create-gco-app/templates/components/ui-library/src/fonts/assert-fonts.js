import { maximizeLocale } from '@galanov-and-co/i18n';
import { readFileSync } from 'node:fs';

/** Every system has fonts for Latin, Cyrillic and Greek. */
const EVERYWHERE = ['Latn', 'Cyrl', 'Grek'];

/**
 * Stops a build whose languages include one that `fonts.css` doesn't name, so that no language is shown in a font chosen
 * by accident. JavaScript for the same reason as `vite.js`.
 *
 * @param {readonly string[]} languages
 */
export function assertFonts(languages) {
  const css = readFileSync(new URL('./fonts.css', import.meta.url), 'utf8');
  const named = [...css.matchAll(/:lang\(([\w-]+)\)/g)].map(([, tag]) => tag);
  const missing = languages.filter(
    (language) =>
      !EVERYWHERE.includes(maximizeLocale(language)?.script ?? '') &&
      !named.some((tag) => language === tag || language.startsWith(`${tag}-`)),
  );
  if (missing.length > 0) {
    throw new Error(
      `No font for ${missing.join(', ')}: name its system fonts in src/fonts/fonts.css.`,
    );
  }
}
