/**
 * The home screen's texts and the width each is drawn in.
 *
 * Android sizes a text left to its own width to the measured one-line width,
 * then breaks the text again inside that box; for some right-to-left strings
 * the second pass wants a pixel more, and the last word moves to a line the
 * one-line box hides. A text given the screen's width (`self-stretch`), or held
 * to one line, is measured and drawn against the same width. `className` is
 * inert under jest, so this holds the classes; the drawing is checked on a
 * device.
 */
import { renderRouter, screen } from 'expo-router/testing-library';
import path from 'node:path';

import type { StoredLanguage } from '@/utils/i18n/storage';

let mockStored: StoredLanguage = { language: 'en' };
jest.mock('@/utils/i18n/storage', () => ({
  readStored: () => mockStored,
  writeStored: (change: StoredLanguage) => {
    mockStored = { ...mockStored, ...change };
  },
}));

interface Node {
  readonly type: string;
  readonly props: Record<string, unknown>;
  readonly children: readonly (Node | string)[] | null;
}

/** Every outermost text of the tree: a text inside a text is part of its line. */
function texts(node: Node | string | readonly (Node | string)[] | null): Node[] {
  if (node === null || typeof node === 'string') return [];
  if (Array.isArray(node)) return (node as readonly (Node | string)[]).flatMap(texts);
  const one = node as Node;
  return one.type === 'Text' ? [one] : texts(one.children);
}

describe('the home screen', () => {
  it("draws every text in the screen's width, or on one line", () => {
    renderRouter(path.resolve(__dirname, '../src/app'), { initialUrl: '/' });
    const found = texts(screen.toJSON());
    expect(found).toHaveLength(5);
    const leftToItsOwnWidth = found.filter(
      (text) =>
        text.props['numberOfLines'] !== 1 &&
        !(
          String(text.props['className']).split(' ').includes('self-stretch') &&
          String(text.props['className']).split(' ').includes('text-center')
        ),
    );
    expect(leftToItsOwnWidth.map((text) => text.props['testID'] ?? text.children)).toEqual([]);
  });
});
