/** Types for `release-age-exceptions.mjs`, which CI runs under plain `node`. */

export function main(
  env: Record<string, string | undefined>,
  get?: (path: string) => Promise<{ status: number; body: unknown }>,
  published?: (name: string) => Promise<Record<string, string>>,
): Promise<number>;
