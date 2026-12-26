/**
 * Physical inline-axis value: a four-value `margin`, `padding` or `inset` whose fourth part (left) differs from
 * its second (right). A part is a run of non-space characters, or a function call whose parentheses may hold
 * spaces, nested three deep.
 */
export const FOUR_VALUE_MIRROR_UNSAFE =
  '/^\\s*((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s+(?!\\2\\s*$)((?:[^\\s()]|\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\))+)\\s*$/';
