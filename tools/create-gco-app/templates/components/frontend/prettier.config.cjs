const baseConfig = require('@galanov-and-co/config-prettier');

module.exports = {
  ...baseConfig,
  plugins: ['prettier-plugin-astro'],
  overrides: [
    {
      files: '*.astro',
      options: {
        parser: 'astro',
      },
    },
  ],
};
