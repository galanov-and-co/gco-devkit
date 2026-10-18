import { useEffect } from 'react';

import { useI18n } from './provider';

/**
 * Apply the language a `<scheme>://language/<tag>` link names (Expo Router
 * hands the route its `tag`). The choice is kept like a picker choice; a
 * pseudo-locale in production, or a language the app does not ship, does
 * nothing.
 */
export function useLanguageLink(tag: string | string[] | undefined): void {
  const { setLanguage } = useI18n();
  useEffect(() => {
    if (typeof tag === 'string') setLanguage(tag);
  }, [tag, setLanguage]);
}
