import type { Config } from 'stylelint';

/** `tokens` is the path of the UI library's `tokens.css`, relative to the Stylelint configuration file. */
export default function uiLibrary(options: { tokens: string }): Config;
