/**
 * The names the registry is keyed by. A leaf module: the build scripts import
 * it too, so it imports nothing.
 */

/** The data sets whose CLDR coverage decides format resolution (decisions.md PD-05). */
export const DATA_SETS = ['plural', 'number', 'date', 'relativeTime', 'list'] as const;
export type DataSet = (typeof DATA_SETS)[number];

/** The sets option B loads as FormatJS data; plural rules come from `pluralRuleFor`. */
export type FormatDataSet = Exclude<DataSet, 'plural'>;
export const FORMAT_DATA_SETS: readonly FormatDataSet[] = ['number', 'date', 'relativeTime', 'list'];

/**
 * The sets an engine is probed for: the data sets plus collation. No collation data is loaded: a collator is built
 * with the language's own tag where the engine claims it and with `en`, root order, where it does not (PD-139).
 */
export const CAPABILITY_SETS = [...DATA_SETS, 'collator'] as const;
export type CapabilitySet = (typeof CAPABILITY_SETS)[number];

/** The engines the probe measured, in the order the registry lists them. */
export const ENGINES = ['node', 'workerd', 'chromium', 'webkit', 'gecko', 'hermes-ios', 'hermes-android'] as const;
export type Engine = (typeof ENGINES)[number];

/** The browser engines the allowlist is read from (decisions.md PD-44). */
export const BROWSER_ENGINES = ['chromium', 'webkit', 'gecko'] as const satisfies readonly Engine[];
