import preview from '../../../.storybook/preview.ts';
import Close from '../../icons/close.svg';
import Globe from '../../icons/globe.svg';
import Button from './Button.astro';

const meta = preview.meta({
  title: 'Components/Button',
  component: Button,
  args: {
    slots: { default: [{ component: Globe, props: { 'aria-hidden': 'true' } }, 'Language'] },
  },
});

export const Default = meta.story();

export const OnlyAnIcon = meta.story({
  args: {
    'aria-label': 'Close',
    slots: { default: { component: Close, props: { 'aria-hidden': 'true' } } },
  },
});

export const Hover = meta.story({ parameters: { pseudo: { hover: true } } });

export const Focus = meta.story({ parameters: { pseudo: { focusVisible: 'button' } } });
