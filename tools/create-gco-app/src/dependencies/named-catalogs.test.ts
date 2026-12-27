import { describe, it, expect } from 'vitest';
import type { Component } from '../engine/template.js';
import {
  MOBILE_ONLY_CATALOGS,
  UI_LIBRARY_CATALOG,
  hasMobileComponent,
  namedCatalogsFor,
} from './named-catalogs.js';

const component = (type: Component['type']): Component => ({
  name: 'x',
  type,
  path: `x/${type}`,
});

const CATALOGS = {
  expo: { expo: '57.0.12' },
  mobile: { 'react-native-svg': '15.14.0' },
};

describe('named catalogs — the condition the Expo catalog shares with its notifier', () => {
  it('pins which catalogs are mobile-only', () => {
    // Both are dropped from a non-mobile project, so both are listed here. A new
    // mobile-only catalog that is not added to this list ships into every project
    // — and only an expo-BEARING one would be caught downstream by H1.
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

  it('drops every mobile-only catalog when no mobile component is present', () => {
    expect(namedCatalogsFor(CATALOGS, [component('website')])).toEqual({});
    expect(namedCatalogsFor(CATALOGS, [])).toEqual({});
  });

  it('keeps them all when a mobile component is present, alongside any other', () => {
    expect(
      namedCatalogsFor(CATALOGS, [component('website'), component('mobile')]),
    ).toEqual(CATALOGS);
  });

  it("drops the UI library's catalog when no website is present", () => {
    const withLibrary = { [UI_LIBRARY_CATALOG]: { stylelint: '18.2.0' } };
    expect(namedCatalogsFor(withLibrary, [component('worker'), component('mobile')])).toEqual({});
    expect(namedCatalogsFor(withLibrary, [component('website')])).toEqual(withLibrary);
  });

  it('never gates a catalog that no component type owns', () => {
    // The filter is an explicit list, not "everything except the default", so a
    // future named catalog reaches non-mobile projects untouched.
    const withOther = { ...CATALOGS, tooling: { eslint: '10.0.0' } };
    expect(namedCatalogsFor(withOther, [component('worker')])).toEqual({
      tooling: { eslint: '10.0.0' },
    });
  });
});
