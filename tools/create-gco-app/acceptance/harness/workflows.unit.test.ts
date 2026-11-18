/**
 * UNIT — `substituteInputs` turns a reusable's `working-directory` expression into the directory a caller's
 * `with:` names, so a run step is checked against the right `package.json`.
 */
import { describe, expect, it } from 'vitest';
import { substituteInputs } from './workflows.js';

const E2E_DIRECTORY = '${{ inputs.website-path || inputs.frontend-path }}';

describe('substituteInputs', () => {
  it('substitutes a single input, and its quoted fallback when the caller passes none', () => {
    expect(substituteInputs('${{ inputs.service-path }}', { 'service-path': 'edge/workers/api' })).toBe(
      'edge/workers/api',
    );
    expect(substituteInputs("${{ inputs.frontend-path || 'frontend' }}", {})).toBe('frontend');
    expect(substituteInputs('${{ inputs.service-path }}', {})).toBe('${{ inputs.service-path }}');
  });

  it('reads the first input of a chain the caller set, as `||` does', () => {
    expect(substituteInputs(E2E_DIRECTORY, { 'website-path': 'website/main' })).toBe('website/main');
    expect(substituteInputs(E2E_DIRECTORY, { 'frontend-path': 'frontend/main' })).toBe('frontend/main');
    expect(substituteInputs(E2E_DIRECTORY, { 'website-path': '', 'frontend-path': 'frontend/main' })).toBe(
      'frontend/main',
    );
    expect(
      substituteInputs(E2E_DIRECTORY, { 'website-path': 'website/main', 'frontend-path': 'frontend/main' }),
    ).toBe('website/main');
  });

  it('keeps a chain the caller set none of, unless it ends in a fallback', () => {
    expect(substituteInputs(E2E_DIRECTORY, {})).toBe(E2E_DIRECTORY);
    expect(substituteInputs("${{ inputs.website-path || inputs.frontend-path || 'web' }}", {})).toBe('web');
  });
});
