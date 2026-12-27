import preview from '../../../.storybook/preview.ts';
import PageColumn from './PageColumn.astro';

const meta = preview.meta({ title: 'Components/Page column', component: PageColumn });

export const Default = meta.story({
  args: {
    slots: {
      default:
        '<p>The column stays in the middle of a wide screen. On a phone it fills the width and keeps a little space on both sides, so that the text never touches the edge.</p>',
    },
  },
});
