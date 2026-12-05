/**
 * UNIT — `substituteInputs` turns a reusable's `working-directory` expression into the directory a caller's
 * `with:` names, so a run step is checked against the right `package.json`. `classifyRunStep` tells a pnpm
 * built-in, which runs locally as written, from a `package.json` script.
 */
import { describe, expect, it } from 'vitest';
import { classifyRunStep, substituteInputs } from './workflows.js';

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
