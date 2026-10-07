import { useRouter } from 'expo-router';

import { LanguagePicker } from '@/utils/i18n';

/** The language picker (`@/utils/i18n`); a choice returns to the previous screen. */
export default function LanguagesScreen() {
  const router = useRouter();
  return <LanguagePicker onChosen={() => router.canGoBack() && router.back()} />;
}
