/**
 * The language trigger: a button that opens the language sheet over the
 * screen it sits on. It holds the sheet's open state, so a route that renders
 * it holds none (`portfolio/rules/mobile/code-quality.md` §5).
 */
import { useState } from 'react';

import { Button, ButtonText } from '@/components/ui/button';

import { LanguageSheet } from './language-sheet';
import { useI18n } from './provider';

export function LanguageTrigger() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button testID="language-trigger" variant="outline" onPress={() => setOpen(true)}>
        <ButtonText>{t('app.picker.label')}</ButtonText>
      </Button>
      <LanguageSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}
