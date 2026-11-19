import { describe, expect, it } from 'vitest';

import { parseGateMinutes, parsePublishTime } from './node-deps.js';

describe('parseGateMinutes', () => {
  it('reads the minutes pnpm prints', () => {
    expect(parseGateMinutes('10080\n')).toBe(10_080);
  });

  it.each(['undefined\n', '', '7d', '-1'])('refuses %j', (stdout) => {
    expect(() => parseGateMinutes(stdout)).toThrow(/not a number of minutes/);
  });
});

describe('parsePublishTime', () => {
  const timeMap = JSON.stringify({
    created: '2019-02-26T11:45:21.738Z',
    '11.12.0': '2026-11-10T16:07:00.457Z',
    '11.13.0': '2026-11-16T16:30:08.495Z',
  });

  it("picks the version's entry from the time map", () => {
    expect(parsePublishTime(timeMap, '11.12.0')).toEqual(new Date('2026-11-10T16:07:00.457Z'));
  });

  it.each([
    ['a version the map lacks', timeMap, '9.9.9'],
    ['a bare string', '"2026-11-10T16:07:00.457Z"', '11.12.0'],
    ['an unparseable date', JSON.stringify({ '11.12.0': 'soon' }), '11.12.0'],
  ])('refuses %s', (_label, stdout, version) => {
    expect(() => parsePublishTime(stdout, version)).toThrow(/no publish time/);
  });
});
