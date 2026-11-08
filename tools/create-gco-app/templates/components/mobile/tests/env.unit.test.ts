/**
 * Unit test for `src/utils/env.ts` — the coverage-gated logic file in the
 * scaffold baseline (`portfolio/rules/mobile/testing.md` §3 scopes coverage to
 * `src/utils/**` + `src/modules/**`). `resolveApiOrigin()` reads the env on each call, so both
 * branches of the `EXPO_PUBLIC_*` fallback are covered without re-importing.
 */
import { resolveApiOrigin } from '@/utils/env';

const KEY = 'EXPO_PUBLIC_API_ORIGIN';

describe('resolveApiOrigin', () => {
  afterEach(() => {
    delete process.env[KEY];
  });

  it('uses EXPO_PUBLIC_API_ORIGIN when set', () => {
    process.env[KEY] = 'https://app.example.test';
    expect(resolveApiOrigin()).toBe('https://app.example.test');
  });

  it('falls back to the local stack origin when unset', () => {
    delete process.env[KEY];
    expect(resolveApiOrigin()).toBe('http://localhost:3000');
  });
});
