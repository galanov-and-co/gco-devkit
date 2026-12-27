import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The root README's paragraph on each component type's language UI, under "Languages". `create` renders it through
 * `templates/root/README.md.eta`; `add` writes it when a project gains its first component of that type.
 */
export const LANGUAGE_UI_PARAGRAPHS = {
  website: [
    "Each website's header carries the UI library's language picker, `packages/ui-library/src/components/language-picker/`:",
    'a row per language the website ships, pseudo-locales left out, each in its own name and linking the current page in',
    'that language, with a search. Choosing a row stores the choice in the `locale` cookie. At the end of the page the',
    "library's `language-offer/` offers the browser's language when the page is in another, until the reader chooses a",
    'language or closes it. Both follow the attribute contract of `@galanov-and-co/i18n/picker` ("Language picker" in',
    '`node_modules/@galanov-and-co/i18n/README.md`): restyle them freely and keep the `data-lang-*` attributes.',
  ].join('\n'),
  mobile: [
    "Each app's home screen carries `LanguageTrigger`, which opens a language sheet over the screen,",
    '`src/utils/i18n/language-sheet.tsx`: a radio row per language the app ships, pseudo-locales left out, each in its own',
    "name, the chosen language first, then the device's languages (`sheet-rows.ts`), with a search. Choosing a row switches",
    "the app's language and keeps the choice; a language written the other way asks for a restart. The app has no languages",
    "screen; the deep link `language/<tag>` switches the language too. Restyle the sheet freely and keep its rows' languages,",
    'radio state and search.',
  ].join('\n'),
} as const;

export type LanguageUiType = keyof typeof LANGUAGE_UI_PARAGRAPHS;

/** The heading after "Languages" in the README `create` writes: a paragraph goes before it. */
const NEXT_HEADING = '\n## Dev Stack\n';

/** A paragraph's first line, which tells whether the README already holds it, edited later lines or not. */
function opening(type: LanguageUiType): string {
  return LANGUAGE_UI_PARAGRAPHS[type].split('\n')[0]!;
}

/**
 * Write the language-UI paragraph of `type` into the project's root README, as `create` writes it, when the README
 * lacks it. The website's goes before the app's, both before "## Dev Stack", or at the end of a README without that
 * heading. A project without a root README is left without one. Returns whether the README changed.
 */
export async function ensureLanguageUiParagraph(
  projectRoot: string,
  type: string,
): Promise<boolean> {
  if (!(type in LANGUAGE_UI_PARAGRAPHS)) return false;
  const uiType = type as LanguageUiType;
  const readmePath = path.join(projectRoot, 'README.md');
  let readme: string;
  try {
    readme = await readFile(readmePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
  if (readme.includes(opening(uiType))) return false;

  const block = `\n${LANGUAGE_UI_PARAGRAPHS[uiType]}\n`;
  const before = uiType === 'website' ? readme.indexOf(`\n${opening('mobile')}`) : -1;
  const at = before >= 0 ? before : readme.indexOf(NEXT_HEADING);
  const next =
    at >= 0
      ? `${readme.slice(0, at)}\n${LANGUAGE_UI_PARAGRAPHS[uiType]}\n${readme.slice(at)}`
      : `${readme.endsWith('\n') ? readme : `${readme}\n`}${block}`;
  await writeFile(readmePath, next);
  return true;
}
