import type { HTMLAttributes, HTMLTag } from 'astro/types';

/** The options a component passes on to its HTML element: all of them, but no styles from outside. */
export type NativeOptions<Tag extends HTMLTag> = Omit<
  HTMLAttributes<Tag>,
  'class' | 'class:list' | 'style'
>;

/** The options of a component that takes nothing but what stands inside it. */
export interface OnlyContent {
  children?: unknown;
}
