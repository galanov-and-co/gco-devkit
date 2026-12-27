import preview from '../preview.ts';
import PlainText from './PlainText.astro';

const meta = preview.meta({ title: 'Foundations/Plain text', component: PlainText });

export const Default = meta.story();

export const LinkHover = meta.story({ parameters: { pseudo: { hover: 'a' } } });

export const LinkFocus = meta.story({ parameters: { pseudo: { focusVisible: 'a' } } });
