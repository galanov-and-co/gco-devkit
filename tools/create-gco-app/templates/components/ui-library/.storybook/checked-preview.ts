import type { Preview } from '@storybook-astro/framework';
import type { Component } from 'svelte';

/**
 * The options of an Astro component, which takes them first, or of a Svelte component, which takes them second. Only
 * `astro check` knows an Astro component's options. For every other tool they are unknown.
 */
type OptionsOf<C> = C extends (options: infer Options) => unknown
  ? Options
  : C extends Component<infer Options>
    ? Options
    : Record<string, unknown>;
type Args<C> = Partial<OptionsOf<C>> & { slots?: Record<string, unknown> };

type Meta = ReturnType<Preview['meta']>;
type MetaInput = Omit<Parameters<Preview['meta']>[0], 'component' | 'args'>;
type StoryInput = Omit<Extract<Parameters<Meta['story']>[0], object>, 'args'>;

/** The Astro add-on accepts any option in a story. This type compares them with the component's own. */
export interface CheckedPreview {
  meta<C>(input: MetaInput & { component: C; args?: Args<C> }): {
    story(input?: StoryInput & { args?: Args<C> }): ReturnType<Meta['story']>;
  };
}
