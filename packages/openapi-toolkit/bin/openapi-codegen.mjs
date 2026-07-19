#!/usr/bin/env node
/**
 * Entry point for the openapi-codegen binary.
 * Delegates to the manifest-driven runner in src/run-codegen.ts.
 *
 * Runs under plain `node` and registers tsx from this package's own
 * dependencies — see openapi-manifest-check.mjs for why.
 */
import { register } from "tsx/esm/api";

register();

await import("../src/run-codegen.ts");
