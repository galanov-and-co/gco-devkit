import preview from '../preview.ts';
import Tokens from './Tokens.astro';

const meta = preview.meta({ title: 'Foundations/Tokens', component: Tokens });

export const Colours = meta.story({ args: { family: '--color-' } });

export const TextSizes = meta.story({ args: { family: '--font-size-' } });

export const Spacing = meta.story({ args: { family: '--space-' } });
