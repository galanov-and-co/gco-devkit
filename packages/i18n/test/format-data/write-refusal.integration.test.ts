/**
 * `writeFormatData` refuses a set FormatJS has no data file for, naming the language, the set and the locale it
 * resolved to (`build/format-data.ts`). Every registry language has its files, so the package's resolution of
 * `locale-data/` files is made to find none.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type * as NodeModule from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

const root = mkdtempSync(path.join(tmpdir(), 'i18n-format-data-refusal-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  vi.doUnmock('node:module');
  vi.resetModules();
});

/** `./build` with FormatJS's `locale-data/<tag>.js` files unresolvable, as in an install that lacks them. */
async function buildWithoutLocaleData() {
  vi.resetModules();
  vi.doMock('node:module', async (original) => {
    const actual = await original<typeof NodeModule>();
    const createRequire = (url: string | URL) => {
      const require = actual.createRequire(url);
      const resolve = (id: string) => {
        if (id.includes('/locale-data/')) throw new Error(`Cannot find module '${id}'`);
        return require.resolve(id);
      };
      return Object.assign(Object.create(require) as NodeJS.Require, { resolve });
    };
    return { ...actual, createRequire };
  });
  const { I18nError } = await import('../../src/shared/errors.js');
  return { ...(await import('../../src/build/format-data.js')), I18nError };
}

describe('writeFormatData with no FormatJS data file', () => {
  it('throws I18nError naming the language, the set and its resolved locale: new’s date, as ne', async () => {
    const { I18nError, writeFormatData } = await buildWithoutLocaleData();
    expect(() => writeFormatData(['new'], 'workerd', path.join(root, 'workerd'))).toThrow(I18nError);
    expect(() => writeFormatData(['new'], 'workerd', path.join(root, 'workerd'))).toThrow(
      'new: FormatJS has no number data for "ne"',
    );
    expect(() => writeFormatData(['new'], 'browser', path.join(root, 'browser'), { sets: ['date'] })).toThrow(
      'new: FormatJS has no date data for "ne"',
    );
  });

  it('control: with the files resolvable, the same calls write', async () => {
    vi.resetModules();
    const { writeFormatData } = await import('../../src/build/format-data.js');
    expect(writeFormatData(['new'], 'browser', path.join(root, 'control'), { sets: ['date'] })).toHaveLength(1);
  });
});
