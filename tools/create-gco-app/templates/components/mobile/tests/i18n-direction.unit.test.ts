/**
 * Layout direction follows the app's resolved language, not the device.
 * `I18nManager` is mocked: `isRTL` is what the running layout reports.
 */
import { I18nManager } from 'react-native';

import { directionOf, syncDirection } from '@/utils/i18n/direction';

const allowRTL = jest.spyOn(I18nManager, 'allowRTL').mockImplementation(() => undefined);
const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation(() => undefined);

function layoutReports(isRTL: boolean): void {
  Object.defineProperty(I18nManager, 'isRTL', { value: isRTL, configurable: true, writable: true });
}

describe('syncDirection', () => {
  it('turns RTL off when the layout is RTL (an Arabic device) and the app resolved en', () => {
    layoutReports(true);
    expect(syncDirection('en')).toBe(true);
    expect(allowRTL).toHaveBeenCalledWith(false);
    expect(forceRTL).toHaveBeenCalledWith(false);
  });

  it('turns RTL on for Arabic on a left-to-right layout, and asks for a restart', () => {
    layoutReports(false);
    expect(syncDirection('ar')).toBe(true);
    expect(allowRTL).toHaveBeenCalledWith(true);
    expect(forceRTL).toHaveBeenCalledWith(true);
  });

  it('still pins the direction, with no restart, when the layout already agrees', () => {
    layoutReports(false);
    expect(syncDirection('fr')).toBe(false);
    expect(forceRTL).toHaveBeenCalledWith(false);
    layoutReports(true);
    expect(syncDirection('he')).toBe(false);
    expect(forceRTL).toHaveBeenCalledWith(true);
  });
});

describe('directionOf', () => {
  it.each([
    ['ar', 'rtl'],
    ['fa', 'rtl'],
    ['he', 'rtl'],
    ['en', 'ltr'],
    ['ja', 'ltr'],
    ['ar-XB', 'rtl'],
    ['en-XA', 'ltr'],
    ['xx', 'ltr'],
  ])('%s is %s', (tag, direction) => {
    expect(directionOf(tag)).toBe(direction);
  });
});
