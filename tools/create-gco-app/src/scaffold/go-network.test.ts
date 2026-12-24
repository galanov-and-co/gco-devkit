import { describe, expect, it } from 'vitest';
import { GO_NETWORK_RETRY_MS, GO_NETWORK_TRIES, goNetworkRetryPause, isGoNetworkFailure } from './go-network.js';

describe('isGoNetworkFailure', () => {
  it.each([
    [
      'a sum.golang.org TLS handshake timeout (gco-devkit#1590)',
      'Get "https://sum.golang.org/lookup/x@v1.0.0": net/http: TLS handshake timeout',
    ],
    [
      'an HTTP/2 stream the peer reset (gco-devkit#1704)',
      'reading https://sum.golang.org/tile/8/0/x218/326: stream error: stream ID 57; INTERNAL_ERROR; received from peer',
    ],
    ['a connection reset', 'read tcp 192.0.2.2:51234->198.51.100.1:443: read: connection reset by peer'],
    ['an i/o timeout', 'dial tcp 198.51.100.1:443: i/o timeout'],
    ['a refused connection', 'dial tcp 198.51.100.1:443: connect: connection refused'],
    ['an unresolved host', 'dial tcp: lookup proxy.golang.org: no such host'],
    ['a client deadline', 'Get "https://proxy.golang.org/x/@v/list": context deadline exceeded'],
    ['a proxy 502', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 502 Bad Gateway'],
    ['a proxy 503', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 503 Service Unavailable'],
    ['a proxy 504', 'reading https://proxy.golang.org/x/@v/v1.0.0.zip: 504 Gateway Timeout'],
    ['a SERVFAIL lookup', 'dial tcp: lookup sum.golang.org on 127.0.0.53:53: server misbehaving'],
    ['an EAI_AGAIN lookup', 'dial tcp: lookup proxy.golang.org: Temporary failure in name resolution'],
    ['a read on a connection that timed out', 'read tcp 192.0.2.2:51234->198.51.100.1:443: read: connection timed out'],
    ['an unreachable network', 'dial tcp [2001:db8::1]:443: connect: network is unreachable'],
  ])('reads %s as a network failure', (_name, output) => {
    expect(isGoNetworkFailure(`go: ${output}`)).toBe(true);
  });

  it.each([
    ['the compiler\'s "unexpected EOF"', './main.go:9:1: syntax error: unexpected EOF, expected }'],
    ['a missing go binary', 'spawn go ENOENT'],
    ['a missing module', 'cannot find module providing package example.com/missing'],
    ['a checksum mismatch', 'verifying example.com/x@v1.0.0: checksum mismatch'],
    ['a proxy 404', 'reading https://proxy.golang.org/x/@v/v9.9.9.info: 404 Not Found'],
  ])('does not read %s as a network failure', (_name, output) => {
    expect(isGoNetworkFailure(`go: ${output}`)).toBe(false);
  });
});

describe('the retry schedule', () => {
  it('pins three tries and the backoff between them', () => {
    expect(GO_NETWORK_TRIES).toBe(3);
    expect(GO_NETWORK_RETRY_MS).toEqual([5_000, 15_000]);
    expect(GO_NETWORK_RETRY_MS).toHaveLength(GO_NETWORK_TRIES - 1);
  });

  it('pauses by retry number, holding the last pause past the schedule', () => {
    expect(goNetworkRetryPause(1)).toBe(5_000);
    expect(goNetworkRetryPause(2)).toBe(15_000);
    expect(goNetworkRetryPause(3)).toBe(15_000);
  });
});
