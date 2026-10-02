/** In a production build a pseudo-locale link does nothing. */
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

it.each(['en-XA', 'ar-XB'])('ignores language/%s', (tag) => {
  render(
    <I18nProvider restart={() => Promise.resolve()}>
      <Linked tag={tag} />
    </I18nProvider>,
  );
  expect(screen.getByTestId('locale')).toHaveTextContent('en');
  expect(writeStored).not.toHaveBeenCalledWith({ language: tag });
});
