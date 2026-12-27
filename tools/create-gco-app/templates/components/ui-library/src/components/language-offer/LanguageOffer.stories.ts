import preview from '../../../.storybook/preview.ts';
import LanguageOffer from './LanguageOffer.astro';

const meta = preview.meta({ title: 'Components/Language offer', component: LanguageOffer });

export const Open = meta.story({
  args: {
    offer: {
      lang: 'de',
      dir: 'ltr',
      line: 'Diese Seite gibt es auf Deutsch.',
      link: 'Auf Deutsch lesen',
      href: '#de',
      close: 'Schließen',
    },
  },
});
