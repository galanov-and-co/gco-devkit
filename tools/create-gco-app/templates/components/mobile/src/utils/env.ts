/**
 * Public runtime configuration.
 *
 * `EXPO_PUBLIC_*` vars are inlined by Metro at build time and shipped in the JS
 * bundle in plaintext — configuration, never secrets (design §5.9). Runtime
 * secrets belong in expo-secure-store.
 */
export const apiBaseUrl: string =
  process.env['EXPO_PUBLIC_API_BASE_URL'] ?? 'http://localhost/api';
