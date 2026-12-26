import type { Linter } from 'eslint';

/** Open source packages the UI library may use, `[]` by default. The website gets the same list, which it may not use itself. */
export interface ApprovedPackages {
  approvedPackages?: string[];
}

/** `uiLibrary` is the package name of the UI library, such as `@packages/ui-library`. */
export interface WebsiteUiOptions extends ApprovedPackages {
  uiLibrary: string;
}

/** Rules for the pages of a website. Spread the result into the project's ESLint configuration. */
export function createWebsiteUiConfig(options: WebsiteUiOptions): Linter.Config[];

/** Rules for a UI library. Spread the result into the library's ESLint configuration. */
export function createUiLibraryConfig(options?: ApprovedPackages): Linter.Config[];
