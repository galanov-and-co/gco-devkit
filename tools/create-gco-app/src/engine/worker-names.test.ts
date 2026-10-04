import { describe, expect, it } from 'vitest';
import {
  WORKER_NAME_MAX_LENGTH,
  assertWorkerNamesFit,
  normalizeWorkerName,
  workerNamesFor,
  workerPrefix,
} from './worker-names.js';

describe('Worker names', () => {
  it('prefix frontends and Workers with the project, per environment', () => {
    expect(workerNamesFor('Acme App', { type: 'worker', name: 'api' })).toEqual([
      'acme-app-api',
      'acme-app-api-staging',
      'acme-app-api-production',
    ]);
    expect(workerNamesFor('acme', { type: 'frontend', name: 'main' })).toEqual([
      'acme-main',
      'acme-main-staging',
      'acme-main-production',
    ]);
    expect(workerNamesFor('acme', { type: 'go', name: 'api' })).toEqual([]);
    expect(workerNamesFor('acme', { type: 'mobile', name: 'app' })).toEqual([]);
  });

  it('normalize as the frontend mode switch does', () => {
    expect(normalizeWorkerName('--My__App--')).toBe('my-app');
    expect(workerPrefix('nightale.co')).toBe('nightale-co');
  });

  it('accept a production name of exactly 63 characters', () => {
    // `<project>-x-production` is project + 13 characters.
    const project = 'p'.repeat(WORKER_NAME_MAX_LENGTH - 13);
    expect(() => assertWorkerNamesFit(project, [{ type: 'worker', name: 'x' }])).not.toThrow();
  });

  it('refuse one character more, naming the Worker, its length and the cut', () => {
    const project = 'p'.repeat(WORKER_NAME_MAX_LENGTH - 12);
    expect(() => assertWorkerNamesFit(project, [{ type: 'frontend', name: 'x' }])).toThrow(
      `frontend/x would deploy as the Cloudflare Worker "${project}-x-production", 64 characters; ` +
        'Cloudflare allows 63. Shorten the project or component name by 1.',
    );
  });

  it('ignore long names on components that deploy no Worker', () => {
    expect(() => assertWorkerNamesFit('p'.repeat(80), [{ type: 'go', name: 'api' }])).not.toThrow();
  });

  it('refuse a project name with no letter or digit when a Worker deploys', () => {
    expect(() => assertWorkerNamesFit('___', [{ type: 'worker', name: 'api' }])).toThrow(
      /Project name "___" leaves no letters or digits/,
    );
  });
});
