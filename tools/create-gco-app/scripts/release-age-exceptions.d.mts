/** Types for `release-age-exceptions.mjs`, which CI runs under plain `node`. */

type Answer = { status: number; body: unknown };
type Get = (path: string) => Promise<Answer>;
type Published = (name: string) => Promise<Record<string, string> | null>;

export const FIRST_PARTY: string;
export const PNPM_DEFAULT_AGE: number;
export function isWorkspaceFile(file: string): boolean;
export function readWorkspace(source: string): { age: number; entries: string[]; problem?: undefined } | { problem: string };
export function parseEntry(entry: string): { name: string; versions: string[] } | null;
export function registryReader(fetchImpl?: typeof fetch): Published;
export function check(options: {
  files: { repo: string; label: string; source: string }[];
  published: Published;
  org?: string;
  now?: number;
}): Promise<{ errors: string[]; notes: string[]; checked: number }>;
export function main(
  argv: string[],
  env: Record<string, string | undefined>,
  get?: Get,
  cwd?: string,
  published?: Published,
): Promise<number>;
