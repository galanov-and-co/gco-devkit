import { pseudoText, type PseudoTag } from '@galanov-and-co/i18n/pseudo';

export type TextLanguage = 'en' | PseudoTag;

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

const converted = new WeakMap<Node, { from: string; to: string }>();
let language: TextLanguage = 'en';

function convert(node: Text | Attr): void {
  const element = node instanceof Attr ? node.ownerElement : node.parentElement;
  const now = node.nodeValue ?? '';
  if (element?.closest(UNTOUCHED) || !/\p{L}/u.test(now)) return;
  const known = converted.get(node);
  const from = known?.to === now ? known.from : now;
  // The space around a text stays as it is.
  const [text = ''] = /\S(?:[^]*\S)?/.exec(from) ?? [];
  const to =
    language === 'en' ? from : from.replace(text, () => pseudoText(text, language as PseudoTag));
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

const observer = new MutationObserver((changes) => {
  for (const { type, target, addedNodes } of changes) {
    if (type === 'childList') addedNodes.forEach(convertAll);
    else if (type === 'characterData') convert(target as Text);
    else convertAttributes(target as Element);
  }
});

/**
 * Shows a story's text as `en-XA` (longer and accented) or `ar-XB` (right to left). It changes what was rendered, and
 * again whenever the component renders new text, before the browser paints.
 */
export function showTextAs(next: TextLanguage, root: Element): void {
  language = next;
  document.documentElement.lang = next;
  document.documentElement.dir = next === 'ar-XB' ? 'rtl' : 'ltr';
  convertAll(root);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: READABLE,
  });
}
