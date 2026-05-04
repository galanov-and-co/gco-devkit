/**
 * ESLint Local Plugin
 *
 * Custom ESLint plugin for enforcing project-specific rules
 */

import type { ESLint } from "eslint";

import moduleBoundaryRule from "./rules/module-boundary.js";
import requireD1SessionRule from "./rules/require-d1-session.js";
import schemaOwnershipRule from "./rules/schema-ownership.js";
import testFilenamePatternRule from "./rules/test-filename-pattern.js";

const plugin: ESLint.Plugin = {
  meta: {
    name: "eslint-plugin-local",
    version: "1.0.0",
  },
  rules: {
    "module-boundary": moduleBoundaryRule,
    "require-d1-session": requireD1SessionRule,
    "schema-ownership": schemaOwnershipRule,
    "test-filename-pattern": testFilenamePatternRule,
  },
};

export default plugin;
