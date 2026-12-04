/**
 * When a `go` command that fetches modules failed on the network rather than on its input, and how
 * often to try it again. `runGoModTidy` (create and add) and the acceptance harness's `goInstall`
 * share it, so both retry the same failures with the same pauses.
 */

/** How many times a `go` command that failed on the network runs in all, and the pause before each retry. */
export const GO_NETWORK_TRIES = 3;
export const GO_NETWORK_RETRY_MS = [5_000, 15_000] as const;

/**
 * Output of a `go` command that failed to reach the module proxy or the checksum database: the TLS
 * handshake timeout to sum.golang.org that turned a shard red (gco-devkit#1590); an HTTP/2 stream the
 * peer reset, as sum.golang.org's tile server did (gco-devkit#1704); a connection reset, refused,
 * timed out or unreachable; an i/o timeout or a client deadline; a DNS lookup that found no host, met
 * a misbehaving server or failed temporarily; or a proxy 502, 503 or 504. The compiler's own
 * "unexpected EOF" is left out on purpose: it is a build error.
 */
const NETWORK_FAILURE =
  /TLS handshake timeout|stream error: stream ID \d+; [A-Z_]+; received from peer|connection reset by peer|connection refused|connection timed out|network is unreachable|i\/o timeout|context deadline exceeded|no such host|server misbehaving|Temporary failure in name resolution|\b50[234] (?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/;

/** Whether `output` from a failed `go` command reads as a network failure ({@link NETWORK_FAILURE}). */
export function isGoNetworkFailure(output: string): boolean {
  return NETWORK_FAILURE.test(output);
}

/** The pause before retry number `attempt` (1-based) of a `go` command that failed on the network. */
export function goNetworkRetryPause(attempt: number): number {
  return GO_NETWORK_RETRY_MS[attempt - 1] ?? GO_NETWORK_RETRY_MS[1];
}
