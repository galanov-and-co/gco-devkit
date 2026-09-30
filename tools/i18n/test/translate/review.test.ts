import { describe, expect, it } from 'vitest';

import { jsonOf, parseReview, parseTranslate } from '../../src/translate/review.js';
import { REVIEW_CASES, requestsOf } from './prompts.js';

describe('review', () => {
  for (const [fixture, tag] of REVIEW_CASES) {
    it(`${fixture} ${tag}: the first review prompt equals its snapshot`, async () => {
      const requests = await requestsOf(fixture, tag);
      const review = requests.find((r) => r.kind === 'review');
      await expect(review?.prompt).toMatchFileSnapshot(`./__snapshots__/review/${fixture}.${tag}.md`);
    });
  }

  it('reads the JSON inside a fenced or prefixed reply', () => {
    expect(jsonOf('Here:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(jsonOf('no json')).toBeUndefined();
  });

  it('keeps well-formed items only, and reads a missing verdict as "usable", not "native"', () => {
    expect(parseTranslate('{"items":[{"key":"a","message":"x"},{"key":"b"}]}')).toEqual({
      verdict: { value: 'usable', reason: 'no verdict in the answer' },
      items: [{ key: 'a', message: 'x' }],
    });
    expect(parseReview('{"verdict":{"value":"cannot","reason":"r"},"items":[{"key":"a","result":"pass"},{"key":"b","result":"corrected"},{"key":"c","result":"corrected","message":"m"}]}')).toEqual({
      verdict: { value: 'cannot', reason: 'r' },
      items: [{ key: 'a', result: 'pass' }, { key: 'c', result: 'corrected', message: 'm' }],
    });
  });
});
