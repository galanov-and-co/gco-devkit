import { svelte } from '@storybook-astro/framework/integrations';
import { defineMain } from '@storybook-astro/framework/node';

export default defineMain({
  stories: ['./foundations/*.stories.ts', '../src/**/*.stories.ts'],
  storySorts: [{ order: ['Foundations', 'Components'] }],
  addons: ['@storybook/addon-a11y', '@storybook/addon-docs', 'storybook-addon-pseudo-states'],
  framework: { name: '@storybook-astro/framework', options: { integrations: [svelte()] } },
  core: { disableTelemetry: true },
});
