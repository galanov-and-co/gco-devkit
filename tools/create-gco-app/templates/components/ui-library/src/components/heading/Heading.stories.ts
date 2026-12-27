import preview from '../../../.storybook/preview.ts';
import Heading from './Heading.astro';

const meta = preview.meta({ title: 'Components/Heading', component: Heading });

export const Default = meta.story({ args: { slots: { default: 'Welcome to the site' } } });
