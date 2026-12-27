import preview from '../../../.storybook/preview.ts';
import Link from './Link.astro';

const meta = preview.meta({
  title: 'Components/Link',
  component: Link,
  args: { href: '#', slots: { default: 'Read this page in English' } },
});

export const Default = meta.story();

export const Hover = meta.story({ parameters: { pseudo: { hover: true } } });

export const Focus = meta.story({ parameters: { pseudo: { focusVisible: true } } });
