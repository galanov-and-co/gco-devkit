/** Types for `renovate-records.mjs`, which CI runs under plain `node`. */

export interface RecordsMapRow {
  readonly source: string;
  readonly generated: readonly string[];
}

export const SCAFFOLD_LIST: string;
export const BOT_NAME: string;
export const BOT_EMAIL: string;
export const READ_TOKEN_VAR: string;
export const PUSH_TOKEN_VAR: string;
export const COMMIT_MESSAGE: string;
export const CLEANUP_BRANCH: string;
export const RECORDS_MAP: readonly RecordsMapRow[];
export const COMPAT_DATE: RecordsMapRow;
export const REGISTRY_VAR: string;

export function childEnv(source?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function mergeBase(head: string): string;
export function nameAllowed(itemPath: string, names: Iterable<string>): boolean;
export function recordProblems(before: string, after: string, names: Iterable<string>): string[];
export function catalogWrangler(text: string): string;
export function catalogVersion(text: string, name: string): string;
export function encodedDate(workerd: string): string | undefined;
export function renderCompatDate(wrangler: string, workerd: string): string;
export function compatDateProblems(text: string, wrangler: string, workerd: string): string[];
export function main(argv: string[]): Promise<number>;
