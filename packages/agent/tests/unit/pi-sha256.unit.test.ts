// The adapter's own SHA-256 (the edge build loads no `node:crypto`): checked here against Node's.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { outputModelId } from '../../src/harnesses/pi/provider.js';
import { sha256Hex } from '../../src/harnesses/pi/sha256.js';

const node = (text: string): string => createHash('sha256').update(text).digest('hex');

describe('sha256Hex', () => {
  it('gives the standard digests of the empty string and of "abc"', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  // Every padding case: a message whose length leaves room for the length field in its last block, one that
  // fills it exactly, and one that spills into a block more.
  it.each([1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000])(
    'equals Node’s digest for %i bytes',
    (length) => {
      const text = Array.from({ length }, (_, i) => String.fromCharCode(33 + (i % 90))).join('');
      expect(sha256Hex(text)).toBe(node(text));
    },
  );

  it('hashes text as UTF-8', () => {
    const text = '{"név":"žluťoučký 🐎 — schema"}';
    expect(sha256Hex(text)).toBe(node(text));
  });

  it('gives an output clone the id Node’s digest gave it', () => {
    const schema = { type: 'object', properties: { nonce: { type: 'string' } } };
    expect(outputModelId('openai/gpt-5-nano', schema)).toBe(
      `openai/gpt-5-nano#output-${node(JSON.stringify(schema)).slice(0, 12)}`,
    );
  });
});
