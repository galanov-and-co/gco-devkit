import preview from '../../../.storybook/preview.ts';
import Notice from './Notice.astro';

const meta = preview.meta({ title: 'Components/Notice', component: Notice });

export const Default = meta.story({
  args: { slots: { default: 'This page was translated by a machine.' } },
});
