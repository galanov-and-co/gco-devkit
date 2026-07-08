/**
 * Unit test for the structured log wrapper (design §5.16). Each call must add a
 * Sentry breadcrumb and, in dev, print to the matching console method.
 * `@sentry/react-native` is mocked so no real SDK loads.
 */
jest.mock('@sentry/react-native', () => ({
  init: jest.fn(),
  wrap: (component: unknown) => component,
  addBreadcrumb: jest.fn(),
}));

import * as Sentry from '@sentry/react-native';

import { logger } from '@/utils/log';

const addBreadcrumb = Sentry.addBreadcrumb as jest.Mock;

describe('logger', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    addBreadcrumb.mockClear();
  });

  it('records a breadcrumb and logs a message with data to console', () => {
    const spy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    logger.info('hello', { a: 1 });
    expect(addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'info', message: 'hello', data: { a: 1 } }),
    );
    expect(spy).toHaveBeenCalledWith('hello {"a":1}');
  });

  it('routes error and warning to the right console method', () => {
    const err = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    logger.error('boom');
    logger.warn('careful');
    expect(err).toHaveBeenCalledWith('boom');
    expect(warn).toHaveBeenCalledWith('careful');
    expect(addBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({ level: 'error' }));
    expect(addBreadcrumb).toHaveBeenCalledWith(expect.objectContaining({ level: 'warning' }));
  });

  it('logs a debug message without data', () => {
    const spy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    logger.debug('dbg');
    expect(spy).toHaveBeenCalledWith('dbg');
    expect(addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'debug', message: 'dbg' }),
    );
  });
});
