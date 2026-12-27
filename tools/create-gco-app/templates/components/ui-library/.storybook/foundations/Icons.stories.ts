import preview from '../preview.ts';
import Icons from './Icons.astro';

const meta = preview.meta({ title: 'Foundations/Icons', component: Icons });

export const All = meta.story();
