import { describe, expect, it } from 'vitest';

import { checkArgs, resultChars, unsupportedKeyword } from '../../src/tool-args.js';

const schema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    count: { type: 'integer' },
    ratio: { type: 'number' },
    flag: { type: 'boolean' },
    tags: { type: 'array', items: { type: 'string' } },
    either: { type: ['string', 'number'] },
  },
  required: ['id'],
  additionalProperties: false,
};

describe('checkArgs: coercion then check (D13, W10)', () => {
  it('coerces 1 to "1" for a string property, as Pi does', () => {
    expect(checkArgs(schema, { id: 1 })).toEqual({ ok: true, value: { id: '1' } });
  });

  it('coerces lossless primitives, inside arrays too, and leaves a union type alone', () => {
    expect(
      checkArgs(schema, {
        id: true,
        count: '3',
        ratio: ' 0.5',
        flag: 'false',
        tags: [1, 'b'],
        either: 2,
      }),
    ).toEqual({
      ok: true,
      value: { id: 'true', count: 3, ratio: 0.5, flag: false, tags: ['1', 'b'], either: 2 },
    });
  });

  it('does not coerce what would lose information, and the check fails with text the model reads', () => {
    const result = checkArgs(schema, { id: 'a', count: 'three', flag: 'yes' });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      message: expect.stringMatching(/^invalid arguments: \/count: .+; \/flag: /) as unknown,
    });
    expect(checkArgs(schema, { id: 'a', count: '' })).toMatchObject({ ok: false });
    expect(checkArgs(schema, { id: 'a', count: 'Infinity' })).toMatchObject({ ok: false });
    expect(checkArgs(schema, {})).toMatchObject({
      ok: false,
      message: expect.stringContaining('invalid arguments: /:') as unknown,
    });
    expect(checkArgs(schema, { id: 'a', extra: 1 })).toMatchObject({ ok: false });
  });

  it('never changes the caller-visible arguments', () => {
    const args = { id: 1 };
    checkArgs(schema, args);
    expect(args).toEqual({ id: 1 });
  });

  it('passes a non-object schema and value through, and honours format', () => {
    expect(checkArgs({ type: 'string' }, 5)).toEqual({ ok: true, value: '5' });
    expect(checkArgs({ type: 'array' }, [1])).toEqual({ ok: true, value: [1] });
    expect(checkArgs({ type: 'string', format: 'email' }, 'no')).toMatchObject({ ok: false });
    expect(checkArgs({ type: 'string', format: 'email' }, 'a@b.example')).toMatchObject({
      ok: true,
    });
  });
});

describe('resultChars (D13)', () => {
  it('is 4 characters per token, capped at 500,000, and absent without a cap', () => {
    expect(resultChars(10)).toBe(40);
    expect(resultChars(125_000)).toBe(500_000);
    expect(resultChars(1_000_000)).toBe(500_000);
    expect(resultChars(undefined)).toBeUndefined();
  });
});

describe('unsupportedKeyword', () => {
  it('finds the first unsupported keyword at any depth, or nothing', () => {
    expect(unsupportedKeyword(schema)).toBeUndefined();
    expect(unsupportedKeyword(true)).toBeUndefined();
    expect(unsupportedKeyword({ properties: { a: { not: { nullable: true } } } })).toBe(
      'nullable (at #/properties/a/not)',
    );
  });
});
