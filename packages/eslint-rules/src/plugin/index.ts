/**
 * ESLint Local Plugin
 *
 * Custom ESLint plugin for enforcing project-specific rules
 */

import type { ESLint } from "eslint";

import keepObjectsAsleepRule from "./rules/keep-objects-asleep.js";
import moduleBoundaryRule from "./rules/module-boundary.js";
import noGlobalRegexTestPredicateRule from "./rules/no-global-regex-test-predicate.js";
import noHardcodedUserStringRule from "./rules/no-hardcoded-user-string.js";
import noPhysicalDirectionClassRule from "./rules/no-physical-direction-class.js";
import requireD1SessionRule from "./rules/require-d1-session.js";
import schemaOwnershipRule from "./rules/schema-ownership.js";
import testFilenamePatternRule from "./rules/test-filename-pattern.js";

const plugin: ESLint.Plugin = {
  meta: {
    name: "eslint-plugin-local",
    version: "1.0.0",
  },
  rules: {
    "keep-objects-asleep": keepObjectsAsleepRule,
    "module-boundary": moduleBoundaryRule,
    "no-global-regex-test-predicate": noGlobalRegexTestPredicateRule,
    "no-hardcoded-user-string": noHardcodedUserStringRule,
    "no-physical-direction-class": noPhysicalDirectionClassRule,
    "require-d1-session": requireD1SessionRule,
    "schema-ownership": schemaOwnershipRule,
    "test-filename-pattern": testFilenamePatternRule,
  },
};

export default plugin;
