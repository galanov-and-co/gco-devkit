import { describe, expect, it } from 'vitest';

import { promptsAsked } from './helpers.js';

const TABLE = 'Is mother table created or renamed from another table?';
const COLUMN = 'Is z column in mother table created or renamed from another column?';

describe('promptsAsked', () => {
  it('counts a question redrawn after its answer once', () => {
    expect(promptsAsked(`${TABLE}\n> parent › mother rename table\n${TABLE}\n> parent › mother rename table\n`)).toBe(1);
  });

  it('counts the next question when it appears', () => {
    expect(promptsAsked(`${TABLE}\n${TABLE}\n${COLUMN}\n`)).toBe(2);
  });

  it('does not count a question drawn only in part', () => {
    expect(promptsAsked(`${TABLE}\nIs z column in mother table created or renamed from anoth`)).toBe(1);
  });

  it('counts none before the first question', () => {
    expect(promptsAsked('Reading config file ...\n1 tables\n')).toBe(0);
  });
});
