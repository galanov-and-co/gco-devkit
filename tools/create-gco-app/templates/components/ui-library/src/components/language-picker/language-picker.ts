import { initLanguagePicker } from '@galanov-and-co/i18n/picker';

const table = document.querySelector<HTMLElement>('[data-lang-picker]')?.dataset['matchTable'];
if (table !== undefined) initLanguagePicker({ table });
