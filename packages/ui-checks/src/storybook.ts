/**
 * What the checks expect of a Storybook, for its preview file. Nothing here loads anything: the project passes
 * `pseudoText` in, so that a website, which has no Storybook, needn't install it.
 */

type PseudoLanguage = 'en-XA' | 'ar-XB';
type PseudoText = (text: string, language: PseudoLanguage) => string;

interface Options {
  /** The themes in `visual/checks.ts`, the main one first. The project's own styles or decorator apply the chosen one. */
  themes: [string, ...string[]];
  /** From `@galanov-and-co/i18n/pseudo`. */
  pseudoText: PseudoText;
}

type Decorator = <Story>(
  story: () => Story,
  context: { globals: Record<string, unknown> },
) => Story;

interface Setting {
  toolbar: {
    title: string;
    icon: 'contrast' | 'globe';
    items: (string | { value: string; title: string })[];
    dynamicTitle: boolean;
  };
}

interface StorySettings {
  globalTypes: Record<string, Setting>;
  initialGlobals: Record<string, string>;
  decorators: Decorator[];
}

/** The toolbar settings `text` and, for more than one theme, `theme`, and the decorator that shows a story's text as chosen. */
export function storySettings({ themes, pseudoText }: Options): StorySettings {
  const showTextAs = textSwitch(pseudoText);
  const choice = themes.length > 1;
  return {
    globalTypes: {
      text: {
        toolbar: {
          title: 'Text',
          icon: 'globe',
          items: [
            { value: 'en', title: 'English' },
            { value: 'en-XA', title: 'Longer, accented' },
            { value: 'ar-XB', title: 'Right to left' },
          ],
          dynamicTitle: true,
        },
      },
      ...(choice && {
        theme: {
          toolbar: { title: 'Theme', icon: 'contrast', items: [...themes], dynamicTitle: true },
        },
      }),
    },
    initialGlobals: { text: 'en', ...(choice && { theme: themes[0] }) },
    decorators: [
      (story, { globals }) => {
        // The build of a Storybook also loads the preview file in Node, which has no page.
        const root =
          typeof document === 'undefined' ? null : document.getElementById('storybook-root');
        if (root) showTextAs(globals['text'] as 'en' | PseudoLanguage, root);
        return story();
      },
    ],
  };
}

/** The attributes that somebody sees or hears. All others, such as ids and links, stay. */
const READABLE = [
  'alt',
  'aria-description',
  'aria-label',
  'aria-roledescription',
  'aria-valuetext',
  'placeholder',
  'title',
];
const UNTOUCHED = 'script, style, code, [translate="no"]';

/** Changes what was rendered, and again whenever a component renders new text, before the browser paints. */
function textSwitch(pseudoText: PseudoText) {
  const converted = new WeakMap<Node, { from: string; to: string }>();
  let language: 'en' | PseudoLanguage = 'en';
  let observer: MutationObserver | undefined;

  function convert(node: Text | Attr): void {
    const element = node instanceof Attr ? node.ownerElement : node.parentElement;
    const now = node.nodeValue ?? '';
    if (element?.closest(UNTOUCHED) || !/\p{L}/u.test(now)) return;
    const known = converted.get(node);
    const from = known?.to === now ? known.from : now;
    // The space around a text stays as it is.
    const [text = ''] = /\S(?:[^]*\S)?/.exec(from) ?? [];
    const chosen = language;
    const to = chosen === 'en' ? from : from.replace(text, () => pseudoText(text, chosen));
    converted.set(node, { from, to });
    if (to !== now) node.nodeValue = to;
  }

  function convertAttributes(element: Element): void {
    for (const name of READABLE) {
      const attribute = element.getAttributeNode(name);
      if (attribute) convert(attribute);
    }
  }

  function convertAll(root: Node): void {
    if (root instanceof Text) return convert(root);
    if (!(root instanceof Element)) return;
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) convert(texts.currentNode as Text);
    [root, ...root.querySelectorAll('*')].forEach(convertAttributes);
  }

  function follow(changes: MutationRecord[]): void {
    for (const { type, target, addedNodes } of changes) {
      if (type === 'childList') addedNodes.forEach(convertAll);
      else if (type === 'characterData') convert(target as Text);
      else convertAttributes(target as Element);
    }
  }

  return (next: 'en' | PseudoLanguage, root: Element): void => {
    language = next;
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar-XB' ? 'rtl' : 'ltr';
    convertAll(root);
    observer ??= new MutationObserver(follow);
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: READABLE,
    });
  };
}
