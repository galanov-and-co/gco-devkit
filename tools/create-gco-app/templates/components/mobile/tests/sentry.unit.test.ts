/**
 * Unit test for Sentry initialization (design §5.16). Proves the guardrail: an
 * unset DSN disables Sentry entirely (`enabled: false` → zero network), and a
 * set DSN enables it. `@sentry/react-native` is mocked so no real SDK loads.
 */
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  wrap: (component: unknown) => component,
  addBreadcrumb: jest.fn(),
}));

import * as Sentry from '@sentry/react-native';

import { initSentry } from '@/utils/sentry';

const KEY = 'EXPO_PUBLIC_SENTRY_DSN';
const initMock = Sentry.init as jest.Mock;

describe('initSentry', () => {
  afterEach(() => {
    delete process.env[KEY];
    initMock.mockClear();
  });

  it('is disabled (no network) when the DSN is unset', () => {
    delete process.env[KEY];
    initSentry();
    expect(initMock).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('is enabled when a DSN is set', () => {
    process.env[KEY] = 'https://public@o1.ingest.sentry.io/1';
    initSentry();
    expect(initMock).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: true,
        dsn: 'https://public@o1.ingest.sentry.io/1',
      }),
    );
  });
});
