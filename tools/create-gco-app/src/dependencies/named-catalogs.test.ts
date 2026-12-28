import { describe, it, expect } from 'vitest';
import type { Component } from '../engine/template.js';
import {
  MOBILE_ONLY_CATALOGS,
  hasMobileComponent,
} from './named-catalogs.js';

const component = (type: Component['type']): Component => ({
  name: 'x',
  type,
  path: `x/${type}`,
});

describe('named catalogs — the condition the Expo catalog shares with its notifier', () => {
  it('pins which catalogs are mobile-only', () => {
    // A mobile component brings each of these and no other component does, so a new
    // mobile-only catalog that is not added to this list reaches no project.
    expect([...MOBILE_ONLY_CATALOGS].sort()).toEqual(['expo', 'mobile']);
  });

  it.each([
    ['website', false],
    ['worker', false],
    ['go', false],
    ['mobile', true],
  ] as [Component['type'], boolean][])(
    'a %s component alone => hasMobileComponent %s',
    (type, expected) => {
      expect(hasMobileComponent([component(type)])).toBe(expected);
    },
  );
});
