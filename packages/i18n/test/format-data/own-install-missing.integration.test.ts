/**
 * `writeFormatData` without `from` reads FormatJS from this package's own install, whose FormatJS packages are optional
 * peers. One missing there is refused by name, not as data FormatJS lacks. `node:module` is mocked so this package's
 * own require resolves no `@formatjs/intl-numberformat`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import type * as NodeModule from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('node:module', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeModule>();
  const createRequire = (from: string | URL): NodeJS.Require => {
    const real = actual.createRequire(from);
    const resolve = (id: string, options?: { paths?: string[] }): string => {
      if (id.startsWith('@formatjs/intl-numberformat')) throw Object.assign(new Error(`Cannot find module '${id}'`), { code: 'MODULE_NOT_FOUND' });
      return real.resolve(id, options);
    };
    return Object.assign(((id: string): unknown => real(id)) as NodeJS.Require, real, { resolve: Object.assign(resolve, { paths: real.resolve.paths.bind(real.resolve) }) });
  };
  return { ...actual, default: { ...actual, createRequire }, createRequire };
});

const { writeFormatData } = await import('../../src/build/format-data.js');
const { I18nError } = await import('../../src/shared/errors.js');

const root = mkdtempSync(path.join(tmpdir(), 'i18n-own-install-missing-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('writeFormatData from this package’s own install', () => {
  it('refuses a FormatJS package missing from it, naming the package and the install', () => {
    expect(() => writeFormatData(['hy'], 'workerd', root)).toThrow(
      new I18nError(`@formatjs/intl-numberformat does not resolve from @galanov-and-co/i18n's own install; install it there to write its number data`),
    );
  });
});
