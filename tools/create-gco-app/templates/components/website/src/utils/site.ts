import pkg from '#pkg';

/**
 * The site's name: configuration the scaffolder writes to `package.json`'s `config.PROJECT_NAME`, never a
 * message, since a product name is not translated. Read rather than written as a literal so no source holds a
 * string a language could miss.
 */
export const siteName: string = pkg.config.PROJECT_NAME;
