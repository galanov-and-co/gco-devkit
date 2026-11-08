/**
 * Unit test for `src/utils/env.ts` — the coverage-gated logic file in the
 * scaffold baseline (`portfolio/rules/mobile/testing.md` §3 scopes coverage to
 * `src/utils/**` + `src/modules/**`). `resolveApiBaseUrl()` reads the env on each call, so both
 * branches of the `EXPO_PUBLIC_*` fallback are covered without re-importing.
 */
import { resolveApiBaseUrl } from '@/utils/env';

const KEY = 'EXPO_PUBLIC_API_BASE_URL';

describe('resolveApiBaseUrl', () => {
  afterEach(() => {
    delete process.env[KEY];
  });

  it('uses EXPO_PUBLIC_API_BASE_URL when set', () => {
    process.env[KEY] = 'https://api.example.test';
    expect(resolveApiBaseUrl()).toBe('https://api.example.test');
  });

  it('falls back to the local Go service base URL when unset', () => {
    delete process.env[KEY];
    expect(resolveApiBaseUrl()).toBe('http://localhost/server');
  });
});
