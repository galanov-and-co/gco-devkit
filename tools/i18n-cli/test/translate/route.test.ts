import { models } from '@galanov-and-co/llm';
import { describe, expect, it } from 'vitest';

import { DEFAULT_ROW, RETRY_ROW, route } from '../../src/translate/route.js';

const cell = (row: string, provider: string, model: string) => ({ row, provider, model, effort: 'high' });

describe('route (D14 option C; the reviewer on the other provider\'s cell of the row)', () => {
  it('both logged in: high-intelligence translates on claude opus and reviews on codex gpt-5.6-sol', () => {
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['claude', 'codex'])).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(DEFAULT_ROW, 'codex', 'gpt-5.6-sol'),
    });
  });

  it('on max-intelligence, astra reviews fable\'s translation, and fable reviews astra\'s when only... both logged in', () => {
    expect(route(RETRY_ROW, models(RETRY_ROW), ['claude', 'codex'])).toEqual({
      translator: cell(RETRY_ROW, 'claude', 'fable'),
      reviewer: cell(RETRY_ROW, 'codex', 'gpt-6-astra'),
    });
    const reversed = [...models(RETRY_ROW)].reverse();
    expect(route(RETRY_ROW, reversed, ['codex', 'claude'])).toEqual({ translator: cell(RETRY_ROW, 'codex', 'gpt-6-astra'), reviewer: cell(RETRY_ROW, 'claude', 'fable') });
  });

  it('translates on the first logged-in cell in the row\'s order', () => {
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['codex'])?.translator).toEqual(cell(DEFAULT_ROW, 'codex', 'gpt-5.6-sol'));
  });

  it('one provider logged in: review on the same cell, marked single-provider (PD-18)', () => {
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['claude'])).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(DEFAULT_ROW, 'claude', 'opus'),
      singleProvider: true,
    });
  });

  it('one provider and the partner row given: the reviewer is that provider\'s partner cell with another model (PD-129)', () => {
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['claude'], models(RETRY_ROW))).toEqual({
      translator: cell(DEFAULT_ROW, 'claude', 'opus'),
      reviewer: cell(DEFAULT_ROW, 'claude', 'fable'),
      singleProvider: true,
    });
    expect(route(RETRY_ROW, models(RETRY_ROW), ['claude'], models(DEFAULT_ROW))?.reviewer).toEqual(cell(RETRY_ROW, 'claude', 'opus'));
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['claude'], models(DEFAULT_ROW))?.reviewer).toEqual(cell(DEFAULT_ROW, 'claude', 'opus'));
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), ['claude', 'codex'], models(RETRY_ROW))?.reviewer).toEqual(cell(DEFAULT_ROW, 'codex', 'gpt-5.6-sol'));
  });

  it('none logged in: no route', () => {
    expect(route(DEFAULT_ROW, models(DEFAULT_ROW), [])).toBeUndefined();
  });
});
