import preview from '../../../.storybook/preview.ts';
import HeaderBar from './HeaderBar.astro';

const meta = preview.meta({ title: 'Components/Header bar', component: HeaderBar });

export const Default = meta.story({
  args: { slots: { default: '<p>What every page offers</p>' } },
});
