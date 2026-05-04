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
    ignores: ["node_modules", "coverage", "src/__tests__/fixtures/**"],
  },

  // ============================================================================
  // Node.js Scripts (openapi toolkit — run via tsx)
  // ============================================================================
  {
    ...createTsConfig(globals.node, import.meta.dirname),
    files: ["**/*.ts"],
    ignores: ["src/__tests__/**"],
  },

  // ============================================================================
  // Test Files (unit and integration)
  // ============================================================================
  {
    ...createTestConfig(local, globals.node, import.meta.dirname),
    files: ["src/__tests__/**/*.ts"],
  },

  // Prettier last to disable conflicting rules
  prettierConfig,
]);
