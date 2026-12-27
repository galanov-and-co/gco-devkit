import preview from '../../../.storybook/preview.ts';
import Field from './Field.astro';

const meta = preview.meta({
  title: 'Components/Field',
  component: Field,
  args: { label: 'Search languages', type: 'search' },
});

export const Empty = meta.story();

export const Filled = meta.story({ args: { value: 'Deutsch' } });

export const Focus = meta.story({ parameters: { pseudo: { focusVisible: 'input' } } });
