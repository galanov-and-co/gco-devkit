import {
  createTsConfig,
  createTestConfig,
  prettierConfig,
} from "@galanov-and-co/config-eslint";
import local from "@galanov-and-co/eslint-rules";
import { defineConfig } from "eslint/config";
import globals from "globals";

export default defineConfig([
  {
    ignores: ["node_modules", "dist", "coverage", "templates/**"],
  },

  // ============================================================================
  // Source Files (CLI — run via Node.js)
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ["**/*.ts"],
    ignores: ["src/__tests__/**"],
    rules: {
      // eslint-plugin-import@2.x is incompatible with ESLint 10's sourceCode API
      // (getTokenOrCommentBefore removed). Disable until plugin is upgraded.
      "import/order": "off",
    },
  },

  // ============================================================================
  // Test Files
  // ============================================================================
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ["src/__tests__/**/*.ts"],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
