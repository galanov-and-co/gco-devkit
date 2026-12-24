/**
 * UNIT — `substituteInputs` turns a reusable's `working-directory` expression into the directory a caller's
 * `with:` names, so a run step is checked against the right `package.json`. `classifyRunStep` tells a pnpm
 * built-in, which runs locally as written, from a `package.json` script. `runsOnInputs` turns a step or job off on
 * the inputs its `if:` reads.
 */
import { describe, expect, it } from 'vitest';
import { behindHeavyCiGate, HEAVY_CI_GATE } from './heavy-ci-gate.js';
import { classifyRunStep, runsOnInputs, substituteInputs } from './workflows.js';

describe('substituteInputs', () => {
  it('substitutes a single input, and its quoted fallback when the caller passes none', () => {
    expect(substituteInputs('${{ inputs.service-path }}', { 'service-path': 'edge/workers/api' })).toBe(
      'edge/workers/api',
    );
    expect(substituteInputs("${{ inputs.website-path || 'website' }}", {})).toBe('website');
    expect(substituteInputs("${{ inputs.website-path || 'website' }}", { 'website-path': 'website/main' })).toBe(
      'website/main',
    );
    expect(substituteInputs('${{ inputs.service-path }}', {})).toBe('${{ inputs.service-path }}');
  });
});

describe('classifyRunStep', () => {
  it.each(['pnpm install --frozen-lockfile', 'pnpm exec gco-doctor', 'pnpm dlx some-tool', 'pnpm peers check'])(
    'reads the pnpm built-in `%s` as infra, not as a script',
    (run) => {
      expect(classifyRunStep(run)).toEqual({ kind: 'infra' });
    },
  );

  it('reads `pnpm <name>` and `pnpm run <name>` as the project script <name>', () => {
    expect(classifyRunStep('pnpm lint:tsc')).toEqual({ kind: 'project-script', check: 'lint:tsc' });
    expect(classifyRunStep('pnpm run build')).toEqual({ kind: 'project-script', check: 'build' });
  });

  it('marks `pnpm run --if-present <name>` optional: an absent script is a no-op there', () => {
    expect(classifyRunStep('pnpm run --if-present i18n:sync')).toEqual({
      kind: 'project-script',
      check: 'i18n:sync',
      ifPresent: true,
    });
  });
});

describe('runsOnInputs', () => {
  it('reads an input bare or in ${{ }}, and its negation', () => {
    for (const condition of ['inputs.has-openapi', '${{ inputs.has-openapi }}', '${{inputs.has-openapi}}']) {
      expect(runsOnInputs(condition, { 'has-openapi': 'true' }), condition).toBe(true);
      expect(runsOnInputs(condition, { 'has-openapi': 'false' }), condition).toBe(false);
    }
    expect(runsOnInputs('${{ !inputs.has-openapi }}', { 'has-openapi': 'false' })).toBe(true);
    expect(runsOnInputs('!inputs.has-openapi', { 'has-openapi': 'true' })).toBe(false);
  });

  it('counts an input that holds nothing as false, and a step with no if: as running', () => {
    expect(runsOnInputs('${{ inputs.has-bundle-size }}', {})).toBe(false);
    expect(runsOnInputs('${{ inputs.has-bundle-size }}', { 'has-bundle-size': '' })).toBe(false);
    expect(runsOnInputs(undefined, {})).toBe(true);
  });

  it('reads past the heavy-CI gate to the condition behind it', () => {
    expect(runsOnInputs(HEAVY_CI_GATE, {})).toBe(true);
    expect(runsOnInputs(behindHeavyCiGate('inputs.has-bundle-size'), { 'has-bundle-size': 'true' })).toBe(true);
    expect(runsOnInputs(behindHeavyCiGate('inputs.has-bundle-size'), {})).toBe(false);
  });

  it('keeps a step whose if: reads anything but inputs', () => {
    for (const condition of [
      "${{ steps.route.outputs.deploy == 'true' }}",
      'always()',
      "${{ inputs.has-openapi && github.event_name == 'push' }}",
      "github.ref == 'refs/heads/main'",
    ]) {
      expect(runsOnInputs(condition, { 'has-openapi': 'false' }), condition).toBe(true);
    }
  });
});
