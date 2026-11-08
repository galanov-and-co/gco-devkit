/**
 * Public runtime configuration.
 *
 * `EXPO_PUBLIC_*` vars are inlined by Metro at build time and shipped in the JS
 * bundle in plaintext — configuration, never secrets (`portfolio/rules/mobile/security.md` §2). Runtime
 * secrets belong in expo-secure-store.
 */

/**
 * Resolve the API base URL from the public env, with a local-stack default. It is the full base URL the app passes
 * to `configure`: the origin plus the service's route prefix (`/server`, or `/edge/<name>` for a Worker).
 */
export function resolveApiBaseUrl(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? 'http://localhost/server';
}

/** API base URL for this build (Metro inlines the EXPO_PUBLIC_* value). */
export const apiBaseUrl: string = resolveApiBaseUrl();
