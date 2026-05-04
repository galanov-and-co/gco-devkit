/**
 * Path normalization utilities for ESLint plugin
 */

/**
 * Convert Windows-style backslashes to POSIX forward slashes
 */
export function toPosix(path: string): string {
  return path.replace(/\\/g, '/');
}

/**
 * Extract basename from a file path, handling both POSIX and Windows separators
 */
export function basename(path: string): string {
  const normalized = toPosix(path);
  const lastSlash = normalized.lastIndexOf('/');
  return lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
}
