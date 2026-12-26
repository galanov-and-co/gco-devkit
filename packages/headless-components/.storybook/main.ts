import { defineMain } from '@storybook/html-vite/node';

export default defineMain({
  stories: ['../src/**/*.stories.ts'],
  addons: ['@storybook/addon-a11y', '@storybook/addon-docs'],
  framework: '@storybook/html-vite',
  core: { disableTelemetry: true },
});
