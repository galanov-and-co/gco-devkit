import meeteiMayek from '@fontsource/noto-sans-meetei-mayek/meetei-mayek-400.css?url';
import nko from '@fontsource/noto-sans-nko/nko-400.css?url';
import olChiki from '@fontsource/noto-sans-ol-chiki/ol-chiki-400.css?url';
import tifinagh from '@fontsource/noto-sans-tifinagh/tifinagh-400.css?url';

/**
 * The stylesheet of each script `src/i18n/fonts.ts` self-hosts, keyed by ISO 15924 code: one Fontsource subset at
 * weight 400, whose `@font-face` names the stack's family. `BaseLayout.astro` links it on a page in that script only,
 * so no other page downloads it or counts it against its page-weight budget.
 */
export const SELF_HOSTED_FONT_CSS: Readonly<Record<string, string>> = {
  Mtei: meeteiMayek,
  Nkoo: nko,
  Olck: olChiki,
  Tfng: tifinagh,
};
