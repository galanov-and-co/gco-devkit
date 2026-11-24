/**
 * UNIT — the marked bindings region of a worker's `wrangler.toml`: read, replace, and refuse
 * a missing or unclosed marker, naming the file.
 */
import { describe, expect, it } from 'vitest';

import { BINDINGS_BEGIN_MARK, BINDINGS_END_MARK } from './marks.js';
import { keepIds, regionState, replaceRegion, splitRegion } from './region.js';

const FILE = 'edge/workers/api/wrangler.toml';

const REGION = [
  BINDINGS_BEGIN_MARK,
  '[[d1_databases]]',
  'binding = "DB_MAIN"',
  'database_name = "main-db"',
  'database_id = "placeholder-replace-with-actual-id"',
  BINDINGS_END_MARK,
  '',
].join('\n');

const BEFORE = 'name = "api"\n# a product comment\n\n';

describe('splitRegion', () => {
  it('splits a file into the text before, the region with its marks, and the text after', () => {
    const parts = splitRegion(`${BEFORE}${REGION}# after\n`, FILE);

    expect(parts).toEqual({ before: BEFORE, region: REGION, after: '# after\n' });
  });

  it('reads marks with trailing spaces or a CRLF ending', () => {
    const text = (BEFORE + REGION.replace(BINDINGS_BEGIN_MARK, `${BINDINGS_BEGIN_MARK}  `)).replaceAll('\n', '\r\n');

    expect(regionState(text)).toBe('closed');
    expect(splitRegion(text, FILE).before).toBe(BEFORE.replaceAll('\n', '\r\n'));
  });

  it('refuses a file with no begin marker, naming the file', () => {
    expect(() => splitRegion(BEFORE, FILE)).toThrow(/edge\/workers\/api\/wrangler\.toml.*BEGIN generated: bindings/s);
    expect(regionState(BEFORE)).toBe('missing');
  });

  it('refuses a region with no end marker after its begin marker, naming the file', () => {
    const unclosed = BEFORE + REGION.replace(`${BINDINGS_END_MARK}\n`, '');

    expect(() => splitRegion(unclosed, FILE)).toThrow(/edge\/workers\/api\/wrangler\.toml.*END generated: bindings/s);
    expect(regionState(unclosed)).toBe('unclosed');
  });

  it('refuses an end marker that comes before the begin marker', () => {
    const swapped = `${BINDINGS_END_MARK}\n${BEFORE}${BINDINGS_BEGIN_MARK}\n`;

    expect(() => splitRegion(swapped, FILE)).toThrow(/wrangler\.toml/);
    expect(regionState(swapped)).toBe('unclosed');
  });

  it('refuses a second begin marker', () => {
    expect(() => splitRegion(BEFORE + REGION + REGION, FILE)).toThrow(/more than one/);
    expect(regionState(BEFORE + REGION + REGION)).toBe('doubled');
  });

  it('reads a marker only at the start of a line', () => {
    expect(regionState(`${BEFORE}  ${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`)).toBe('missing');
  });
});

describe('replaceRegion', () => {
  it('replaces the region alone, leaving every byte around it', () => {
    const next = `${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;

    expect(replaceRegion(`${BEFORE}${REGION}# after\n`, next, FILE)).toBe(`${BEFORE}${next}# after\n`);
  });

  it('refuses to replace in a file whose region is unclosed', () => {
    expect(() => replaceRegion(`${BEFORE}${BINDINGS_BEGIN_MARK}\n`, REGION, FILE)).toThrow(/wrangler\.toml/);
  });
});

describe('keepIds', () => {
  const table = (header: string, binding: string, id: string): string =>
    [header, `binding = "${binding}"`, `database_name = "x"`, `database_id = "${id}"`, ''].join('\n');

  it('carries each hand-filled id per env and binding into the rewritten region', () => {
    const previous = [
      BINDINGS_BEGIN_MARK,
      table('[[d1_databases]]', 'DB_MAIN', 'local-main'),
      table('[[env.staging.d1_databases]]', 'DB_MAIN', 'staging-main'),
      table('[[env.production.d1_databases]]', 'DB_MAIN', 'production-main'),
      BINDINGS_END_MARK,
      '',
    ].join('\n');
    const next = [
      BINDINGS_BEGIN_MARK,
      table('[[d1_databases]]', 'DB_MAIN', 'placeholder-replace-with-actual-id'),
      table('[[d1_databases]]', 'DB_AUDIT', 'placeholder-replace-with-actual-id'),
      table('[[env.staging.d1_databases]]', 'DB_MAIN', 'placeholder-replace-with-staging-id'),
      table('[[env.staging.d1_databases]]', 'DB_AUDIT', 'placeholder-replace-with-staging-id'),
      table('[[env.production.d1_databases]]', 'DB_MAIN', 'placeholder-replace-with-production-id'),
      table('[[env.production.d1_databases]]', 'DB_AUDIT', 'placeholder-replace-with-production-id'),
      BINDINGS_END_MARK,
      '',
    ].join('\n');

    const kept = keepIds(previous, next);

    expect(kept).toBe(
      next
        .replace('[[d1_databases]]\nbinding = "DB_MAIN"\ndatabase_name = "x"\ndatabase_id = "placeholder-replace-with-actual-id"',
          '[[d1_databases]]\nbinding = "DB_MAIN"\ndatabase_name = "x"\ndatabase_id = "local-main"')
        .replace('database_id = "placeholder-replace-with-staging-id"', 'database_id = "staging-main"')
        .replace('database_id = "placeholder-replace-with-production-id"', 'database_id = "production-main"'),
    );
    expect(kept).toContain('binding = "DB_AUDIT"\ndatabase_name = "x"\ndatabase_id = "placeholder-replace-with-staging-id"');
  });

  it('drops the id of a binding the rewritten region no longer holds', () => {
    const previous = `${BINDINGS_BEGIN_MARK}\n${table('[[d1_databases]]', 'DB_GONE', 'gone-id')}${BINDINGS_END_MARK}\n`;
    const next = `${BINDINGS_BEGIN_MARK}\n${BINDINGS_END_MARK}\n`;

    expect(keepIds(previous, next)).toBe(next);
  });
});
