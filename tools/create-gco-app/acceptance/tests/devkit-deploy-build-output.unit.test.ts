/**
 * `deploy-build-output`, the cf half of `deploy-workers`: what it installs, where it runs, and the one
 * command it deploys with. Its steps are read as data; the commands they wrap are proved by the
 * deploy-target, route-guard and read-back unit tests and by the evidence runs.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, string>;
  env?: Record<string, string>;
  'working-directory'?: string;
}
function steps(rel: string): Step[] {
  const doc = parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as { runs: { steps: Step[] } };
  return doc.runs.steps;
}

const ACTION = '.github/actions/deploy-build-output/action.yml';
const DEPLOY_WORKERS = '.github/actions/deploy-workers/action.yml';

describe('deploy-build-output', () => {
  const [install, deploy] = steps(ACTION);

  it('installs cf and its locked closure, then runs one step', () => {
    expect(steps(ACTION)).toHaveLength(2);
    expect(install!.uses).toBe('galanov-and-co/gco-devkit/.github/actions/resolve-locked-tool@v1');
    expect(install!.with).toEqual({ tool: 'cf', importer: '${{ inputs.importer }}', install: 'true' });
  });

  it('deploys from the deploy directory with the locked cf, telemetry and dependency instrumentation off', () => {
    expect(deploy!['working-directory']).toBe('${{ inputs.deploy-dir }}');
    expect(deploy!.env).toMatchObject({
      CF_SEND_TELEMETRY: 'false',
      CLOUDFLARE_DEPENDENCIES_INSTRUMENTATION: 'false',
      CF_BIN: '${{ steps.cf.outputs.bin }}',
      CLOUDFLARE_API_TOKEN: '${{ inputs.cloudflare-api-token }}',
    });
  });

  it('runs exactly `cf deploy --prebuilt --no-provision --force`, or `--dry-run`, and never `versions create`', () => {
    const invocations = deploy!.run!.split('\n').filter((line) => line.includes('"$CF_BIN"'));
    expect(invocations.map((line) => line.trim().split(' 2>&1')[0])).toEqual([
      '"$CF_BIN" deploy --prebuilt --dry-run',
      '"$CF_BIN" deploy --prebuilt --no-provision --force',
    ]);
    expect(deploy!.run).not.toMatch(/versions\s+create/);
    // A real deploy runs only when the route guard chose it.
    expect(deploy!.run).toMatch(/if \[\[ "\$COMMAND" != cf \]\]; then[\s\S]*?exit 1/);
  });

  it('deploy-workers calls it only for a Build Output, and reads its bin back', () => {
    const outer = steps(DEPLOY_WORKERS);
    const call = outer.find((step) => step.uses?.includes('/deploy-build-output@'));
    expect(call?.if).toBe("steps.target.outputs.layout == 'cf'");
    expect(call?.with).toMatchObject({
      'deploy-dir': '${{ steps.target.outputs.deploy-dir }}',
      command: '${{ steps.guard-pre.outputs.command }}',
    });
    const readBack = outer.find((step) => step.name === 'Read back the deployed version');
    expect(readBack?.env?.['CF_BIN']).toBe(`\${{ steps.${call!.id}.outputs.bin }}`);
    // The wrangler deploy is skipped for a Build Output.
    expect(outer.find((step) => step.name === 'Deploy to ${{ inputs.environment }}')?.if).toContain("!= 'cf'");
  });
});
