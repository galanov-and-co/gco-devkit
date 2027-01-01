#!/usr/bin/env node
/**
 * The one mapping of a deploy's environment to its class.
 *
 * A caller of the shared Workers deploy passes `environment` as a class name (`staging`,
 * `production`) or as an environment code (`stg`, `prod`), the name of the one `[env.<code>]`
 * a rendered deployment declares (gco-platform). wrangler deploys `--env <environment>` as given; the
 * production-only guards (the route guard's refusal of an undeclared route change, the
 * pseudo-locale scan) apply to every environment whose class is `production`. Anything else is
 * no deploy environment and is refused, so a misspelt production never deploys unguarded.
 *
 *   node environments.mjs    reads ENVIRONMENT, appends `class=<class>` to GITHUB_OUTPUT; fails when
 *                            the environment has no class or GITHUB_OUTPUT is unset
 *
 * gco-doctor holds a copy (`tools/gco-doctor/src/environments.ts`), since it ships without this
 * directory; its `environments-contract` unit test fails when the two differ.
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { writeOutputs } from '../step-output.mjs';

export const ENVIRONMENT_CLASSES = Object.freeze({
  staging: 'staging',
  stg: 'staging',
  production: 'production',
  prod: 'production',
});

/** The class of `environment`, or undefined when it is no deploy environment. */
export function environmentClass(environment) {
  return Object.hasOwn(ENVIRONMENT_CLASSES, environment) ? ENVIRONMENT_CLASSES[environment] : undefined;
}

/** The refusal for an environment with no class. */
export function unknownEnvironment(environment) {
  return `"${environment}" is not a deploy environment (${Object.keys(ENVIRONMENT_CLASSES).join(', ')})`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const environment = process.env.ENVIRONMENT ?? '';
  const cls = environmentClass(environment);
  if (cls === undefined) {
    console.log(`::error::${unknownEnvironment(environment)}`);
    process.exit(1);
  }
  // Fail closed: a step that writes no class must fail, never leave the class empty for a later gate.
  if (!process.env.GITHUB_OUTPUT) {
    console.log(`::error::GITHUB_OUTPUT is not set, so the class of "${environment}" cannot be written`);
    process.exit(1);
  }
  writeOutputs({ class: cls });
  console.log(`Environment ${environment} is ${cls}`);
}
