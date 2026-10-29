/**
 * The deploy environments and their classes: a class name, or the code a rendered deployment
 * names its one `[env.<code>]` by. A copy of gco-devkit's
 * `.github/actions/deploy-environment/environments.mjs`, which the Workers deploy reusable reads
 * to decide which environments get the production guards; the doctor ships without that
 * directory, and `tests/environments-contract.unit.test.ts` fails when the two differ.
 */

export type EnvironmentClass = 'staging' | 'production';

export const ENVIRONMENT_CLASSES: Readonly<Record<string, EnvironmentClass>> = Object.freeze({
  staging: 'staging',
  stg: 'staging',
  production: 'production',
  prod: 'production',
});

/** The class of `environment`, or undefined when it is no deploy environment. */
export function environmentClass(environment: string): EnvironmentClass | undefined {
  return Object.hasOwn(ENVIRONMENT_CLASSES, environment) ? ENVIRONMENT_CLASSES[environment] : undefined;
}
