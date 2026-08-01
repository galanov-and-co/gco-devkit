#!/usr/bin/env node
/**
 * Entry point for the openapi-workers-strict-gen binary.
 * Delegates to the Workers strict contract generator in src/workers-strict-gen.ts.
 *
 * Runs under plain `node` and registers tsx from this package's own
 * dependencies — see openapi-manifest-check.mjs for why.
 */
import { register } from "tsx/esm/api";

register();

await import("../src/workers-strict-gen.ts");
