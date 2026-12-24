/** Types for `deferred-updates.mjs`, which CI runs under plain `node`. */

type Rule = Record<string, unknown>;
type Config = { extends?: unknown; additionalBranchPrefix?: unknown; packageRules?: Rule[] } | undefined;
type Indexed = { rule: Rule; index: number };
type Answer = { status: number; body: unknown };
type Get = (path: string) => Promise<Answer>;

export const LABEL: string;
export const PRESET: string;
export const PRESET_FILE: string;
export const GATES: readonly Rule[];

export function escapeValue(value: unknown): string;
export function matcherKey(rule: Rule): string;
export function ruleLabel(rule: Rule): string;
export function approvalRules(config: Config): Indexed[];
export function extendsPreset(config: Config): boolean;
export function effectivePresetRules(presetRules: Indexed[], repoConfig: Config): Indexed[];
export function issueRefs(description: unknown, org: string): string[];
export function branchPrefixes(...configs: Config[]): string[];
export function branchPatterns(rule: Rule, prefixes?: string[]): RegExp[];
export const CONFIG_FILES: readonly string[];
export function readRepoConfig(get: Get, org: string, repo: string): Promise<Config>;
export function githubReader(token: string, fetchImpl?: typeof fetch): Get;
export function readAll<T>(get: Get, path: string, pick: (body: unknown) => T[]): Promise<T[]>;
export function check(options: {
  org: string;
  presetConfig: Config;
  repos: { name: string; config: Config }[];
  get: Get;
  viewer?: string;
}): Promise<{ errors: string[]; warnings: string[]; checked: number }>;
export function main(
  argv: string[],
  env: Record<string, string | undefined>,
  get?: Get,
  cwd?: string,
): Promise<number>;
