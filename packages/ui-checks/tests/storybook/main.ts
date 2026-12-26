import type { StorybookConfig } from '@storybook/html-vite';

export default {
  stories: ['./*.stories.ts'],
  staticDirs: ['./static'],
  framework: '@storybook/html-vite',
  core: { disableTelemetry: true },
} satisfies StorybookConfig;
