import { afterEach, describe, expect, it, vi } from 'vitest';

import { log } from './logger.js';

describe('log', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes debug payloads with level and event', () => {
    const spy = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    log.debug('cache_miss', { key: 'user:1' });

    expect(spy).toHaveBeenCalledWith({
      event: 'cache_miss',
      level: 'debug',
      key: 'user:1',
    });
  });

  it('writes info payloads with level and event', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    log.info('request_started', { path: '/api/health' });

    expect(spy).toHaveBeenCalledWith({
      event: 'request_started',
      level: 'info',
      path: '/api/health',
    });
  });

  it('writes warn payloads with level and event', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    log.warn('retry_scheduled', { attempt: 2 });

    expect(spy).toHaveBeenCalledWith({
      event: 'retry_scheduled',
      level: 'warn',
      attempt: 2,
    });
  });

  it('writes error payloads with level and event', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    log.error('unhandled_exception', { message: 'boom' });

    expect(spy).toHaveBeenCalledWith({
      event: 'unhandled_exception',
      level: 'error',
      message: 'boom',
    });
  });

  it('supports logs without additional fields', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    log.info('healthcheck_ok');

    expect(spy).toHaveBeenCalledWith({
      event: 'healthcheck_ok',
      level: 'info',
    });
  });

  it('accepts event names without snake_case restriction', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    log.info('orderCreated');
    log.info('bad-name');

    expect(spy).toHaveBeenNthCalledWith(1, {
      event: 'orderCreated',
      level: 'info',
    });
    expect(spy).toHaveBeenNthCalledWith(2, {
      event: 'bad-name',
      level: 'info',
    });
  });

  it('keeps reserved fields stable when payload includes event/level keys', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    log.info('request_started', {
      event: 'payload_override_attempt',
      level: 'error',
      path: '/api/health',
    });

    expect(spy).toHaveBeenCalledWith({
      event: 'request_started',
      level: 'info',
      path: '/api/health',
    });
  });
});

// THROWAWAY (gco-devkit#1149): proves one red shard turns Build & Test red. Reverted before review.
describe('ci shard red proof', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2);
  });
});
