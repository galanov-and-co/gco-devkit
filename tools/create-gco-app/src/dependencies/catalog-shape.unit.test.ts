import { describe, expect, it } from 'vitest';

import { firstPartyPinRefusal, isAtOrBelowWorkspace, isExactVersion } from './catalog-shape.js';

describe('isExactVersion', () => {
  it.each(['1.2.3', '0.0.1', '10.20.30'])('holds %s exact', (spec) => {
    expect(isExactVersion(spec)).toBe(true);
  });

  it.each([
    ['^1.2.3', 'a caret'],
    ['~1.2.3', 'a tilde'],
    ['>=1.2.3', 'a comparator'],
    ['1.2.3 || 2.0.0', 'a union'],
    ['1.2.3-rc.1', 'a prerelease'],
    ['workspace:*', 'a protocol'],
    ['01.2.3', 'a leading zero semver refuses'],
    ['1.02.3', 'a leading zero in the minor'],
    [undefined, 'a missing entry'],
  ])('refuses %s (%s)', (spec, why) => {
    expect(isExactVersion(spec), why).toBe(false);
  });
});

describe('isAtOrBelowWorkspace', () => {
  it.each([
    ['3.2.1', '3.2.1', true],
    ['3.2.0', '3.2.1', true],
    ['2.9.9', '3.2.1', true],
    ['3.2.2', '3.2.1', false],
    ['4.0.0', '3.2.1', false],
  ])('%s against %s is %s', (pin, workspace, expected) => {
    expect(isAtOrBelowWorkspace(pin, workspace)).toBe(expected);
  });
});

describe('firstPartyPinRefusal', () => {
  it.each(['3.2.1', '3.2.0', '2.0.0'])('accepts %s against the workspace 3.2.1', (pin) => {
    expect(firstPartyPinRefusal(pin, '3.2.1')).toBeUndefined();
  });

  it.each([
    ['3.2.2', "3.2.2 is above the workspace's 3.2.1"],
    ['^3.2.0', '"^3.2.0" is not an exact version'],
    ['01.2.3', '"01.2.3" is not an exact version'],
    [undefined, '"" is not an exact version'],
  ])('refuses %s', (pin, why) => {
    expect(firstPartyPinRefusal(pin, '3.2.1')).toBe(why);
  });
});
