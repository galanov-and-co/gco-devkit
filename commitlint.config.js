// ESM, not CommonJS: this repo's root package.json declares `"type": "module"`, so a
// `module.exports` config (the shape used by the create-gco-app template, whose
// scaffolded roots are CommonJS) fails to load here. The rules below are otherwise the
// same ruleset every scaffolded project gets.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Ensure the subject case is sentence-case, start-case, pascal-case, upper-case or lower-case
    'subject-case': [2, 'never', ['pascal-case', 'upper-case']],
    // Ensure the subject doesn't end with a full stop
    'subject-full-stop': [2, 'never', '.'],
    // Ensure the type is not empty
    'type-empty': [2, 'never'],
    // Ensure the body max length is 150 characters or less
    'body-max-line-length': [2, 'always', 150],
    // Ensure the type is one of the allowed types
    'type-enum': [
      2,
      'always',
      [
        'build', // Changes that affect the build system or external dependencies
        'ci', // Changes to our CI configuration files and scripts
        'docs', // Documentation only changes
        'feat', // A new feature
        'fix', // A bug fix
        'perf', // A code change that improves performance
        'refactor', // A code change that neither fixes a bug nor adds a feature
        'style', // Changes that do not affect the meaning of the code (formatting, etc.)
        'test', // Adding missing tests or correcting existing tests
        'chore', // Other changes that don't modify src or test files
        'deps', // A dependency bump a released package ships, so release-please releases it
      ],
    ],
  },
};
