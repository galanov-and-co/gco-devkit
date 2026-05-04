# @galanov-and-co/config-prettier

Shared Prettier configuration.

## Base Rules

See [index.js](index.js)

## Usage Examples

**Direct reference (no plugins):**

```js
// prettier.config.cjs
module.exports = require('@galanov-and-co/config-prettier');
```

**Extension (with plugins):**

```js
// prettier.config.cjs
const baseConfig = require('@galanov-and-co/config-prettier');

module.exports = {
    ...baseConfig,
    plugins: ['prettier-plugin-astro'],
    overrides: [
        {
            files: '*.astro',
            options: {parser: 'astro'}
        }
    ]
};
```

**package.json:**

```json
{
  "devDependencies": {
    "@galanov-and-co/config-prettier": "latest",
    "prettier": "^3.0.0"
  }
}
```

Use `.cjs` extension in packages with `"type": "module"`.

## First Publish

To publish the initial version, run from this directory:

```bash
pnpm publish --no-git-checks
```
