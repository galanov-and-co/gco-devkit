import { Redirect, useLocalSearchParams } from 'expo-router';

import { useLanguageLink } from '@/utils/i18n';

/**
 * `<scheme>://language/<tag>`: switch to `tag` and keep it, then show the home
 * screen. A pseudo-locale (`en-XA`, `ar-XB`) works outside production only.
 */
export default function LanguageLink() {
  const { tag } = useLocalSearchParams<{ tag: string }>();
  useLanguageLink(tag);
  return <Redirect href="/" />;
}
