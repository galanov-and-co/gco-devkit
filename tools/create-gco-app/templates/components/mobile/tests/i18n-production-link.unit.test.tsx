/**
 * In a production build a pseudo-locale link does nothing, nor does a link to
 * a language the app does not ship: the language stays the device's, and
 * nothing is stored.
 */
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { I18nProvider, useI18n, useLanguageLink } from '@/utils/i18n';

jest.mock('@/utils/i18n/mode', () => ({ MODE: 'production' }));
jest.mock('@/utils/i18n/storage', () => ({ readStored: () => ({}), writeStored: jest.fn() }));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }));

const { writeStored } = jest.requireMock<{ writeStored: jest.Mock }>('@/utils/i18n/storage');

function Linked({ tag }: { tag: string }) {
  useLanguageLink(tag);
  const { locale } = useI18n();
  return <Text testID="locale">{locale}</Text>;
}

beforeEach(() => writeStored.mockClear());

it.each(['en-XA', 'ar-XB', 'xx'])('ignores language/%s', async (tag) => {
  await render(
    <I18nProvider restart={() => Promise.resolve()}>
      <Linked tag={tag} />
    </I18nProvider>,
  );
  expect(screen.getByTestId('locale')).toHaveTextContent('en');
  expect(writeStored).not.toHaveBeenCalled();
});
