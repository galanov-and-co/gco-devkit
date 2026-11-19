/**
 * The home screen's texts and the width each is drawn in.
 *
 * Every text of this screen takes its container's width (`self-stretch`) or is
 * held to one line; none is left as wide as its own text, whatever its
 * alignment. The screen centres its children (`items-center`), so a text left
 * to its own width is a centred one whether or not it says `text-center`.
 * Android sizes such a text to the measured one-line width, then breaks the
 * text again inside that box; for some right-to-left strings the second pass
 * wants a pixel more, and the last word moves to a line the one-line box hides.
 *
 * `className` is inert under jest, so this holds each text's own classes and
 * nothing of the tree around it: a `flex-row` parent, or a wrapper as wide as
 * its content, leaves a `self-stretch` text as narrow as before and passes
 * here. The drawing is checked on a device.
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

function classes(text: Node): string[] {
  return String(text.props['className']).split(' ');
}

describe('the home screen', () => {
  it("draws every text in its container's width, or on one line", async () => {
    await renderRouter(path.resolve(__dirname, '../src/app'), { initialUrl: '/' });
    const found = texts(screen.toJSON());
    // The walk reaches the screen's texts: the rule below holds of none otherwise.
    expect(found.map((text) => text.props['testID'])).toContain('welcome-heading');
    const leftToItsOwnWidth = found.filter(
      (text) => text.props['numberOfLines'] !== 1 && !classes(text).includes('self-stretch'),
    );
    expect(leftToItsOwnWidth.map((text) => text.props['testID'] ?? text.children)).toEqual([]);
  });
});
