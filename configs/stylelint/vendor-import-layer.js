/**
 * Reports a style sheet of an open source package that is imported outside the `vendor` layer (`'layer'`), or at all
 * (`'never'`).
 */
import stylelint from 'stylelint';

const ruleName = 'gco-ui/vendor-import-layer';
const messages = stylelint.utils.ruleMessages(ruleName, {
  rejected: (name) => `Import "${name}" with layer(vendor), so that our own styles always win.`,
  never: (name) => `Import "${name}" in the UI library instead, for the component that needs it.`,
});

/** @type {import('stylelint').Rule} */
const rule = (primary) => (root, result) => {
  if (!primary) return;
  root.walkAtRules(/^import$/i, (atRule) => {
    const name = /^(?:url\(\s*)?["']?([^"')\s]+)/i.exec(atRule.params)?.[1];
    // A path starts with a dot, a slash or an alias such as `@/`; anything else is a package or a web address. Our own UI libraries bring
    // their layers along.
    if (
      !name ||
      /^([./#]|[@~]\/)|[/-]ui-library\//.test(name) ||
      (primary === 'layer' && /\slayer\(\s*vendor\s*\)/i.test(atRule.params))
    )
      return;
    stylelint.utils.report({
      result,
      ruleName,
      node: atRule,
      message: primary === 'never' ? messages.never : messages.rejected,
      messageArgs: [name],
    });
  });
};
rule.ruleName = ruleName;
rule.messages = messages;
rule.meta = { url: 'https://github.com/galanov-and-co/gco-devkit/tree/main/configs/stylelint' };

export default stylelint.createPlugin(ruleName, rule);
