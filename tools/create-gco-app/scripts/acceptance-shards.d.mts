/** Types for `acceptance-shards.mjs`, which CI runs under plain `node`. */

export const DURATIONS_FILE: string;
export const VISUAL_FILE: string;
export const HERMES_FILE: string;
export const HOSTED_FILES: readonly string[];
export const LOCAL_FILES: readonly string[];

export type Lane = 'shared' | 'private';
export type Mode = 'run' | 'structure';

export interface Weighted {
  readonly file: string;
  readonly seconds: number;
  readonly measured?: boolean;
}

export interface Entry {
  readonly files: string[];
  readonly seconds: number;
}

export interface MatrixEntry {
  readonly name: string;
  readonly lane: Lane;
  /** Space-separated paths relative to the package. */
  readonly files: string;
  readonly seconds: number;
}

export function suiteFiles(root?: string): string[];
export function readDurations(root?: string): Record<string, number>;
export function weigh(files: readonly string[], durations: Readonly<Record<string, number>>): Required<Weighted>[];
export function pack(weighted: readonly Weighted[], bound: number): Entry[];
export function groups(mode: string, files: readonly string[]): { lane: Lane; files: string[] }[];
export function fullRunFiles(files: readonly string[]): string[];
export function fleetFiles(files: readonly string[]): string[];
export function localFiles(files: readonly string[]): string[];
export function localRunCommands(files: readonly string[]): string[];
export function parseSelection(value: string, suite: readonly string[]): string[];
export function matrix(
  mode: string,
  bound: number,
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
): { include: MatrixEntry[] };
export function parityMatrix(
  bound: number,
  files: readonly string[],
  durations: Readonly<Record<string, number>>,
  costs: { readonly install: number; readonly checks: number },
): { include: (MatrixEntry & { readonly checks: boolean })[] };
export function parseArgs(argv: readonly string[]): {
  mode: string | undefined;
  bound: number;
  install: number | undefined;
  checks: number | undefined;
  /** `run`'s `--select`: the selected files, space-separated; `''` selects none. */
  select: string | undefined;
};
