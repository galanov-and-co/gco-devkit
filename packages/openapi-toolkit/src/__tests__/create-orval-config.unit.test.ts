import { describe, expect, it } from 'vitest';

import { createOrvalConfig } from '../create-orval-config.js';
import type { CreateOrvalConfigOptions } from '../create-orval-config.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WORKERS_OPTIONS: CreateOrvalConfigOptions = {
  specName: 'workers-edge',
  inputPath: '../../../packages/openapi/dist/edge.yaml',
  output: 'src/generated/orval/edge.zod.ts',
  mode: 'single',
  client: 'zod',
};

const FRONTEND_OPTIONS: CreateOrvalConfigOptions = {
  specName: 'frontend',
  inputPath: '../packages/openapi/dist/frontend.yaml',
  output: 'src/shared/lib/api/index.ts',
  mode: 'tags-split',
  client: 'fetch',
  mutator: {
    path: 'src/shared/lib/api/openapi-client.ts',
    name: 'customInstance',
  },
  mock: true,
};

// ---------------------------------------------------------------------------
// Workers (zod / single) variant
// ---------------------------------------------------------------------------

describe('createOrvalConfig — workers (zod / single)', () => {
  it('uses specName as the top-level config key', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    expect(Object.keys(config)).toEqual(['workers-edge']);
  });

  it('sets input.target to the provided inputPath', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    const entry = config['workers-edge'];
    expect(entry?.input).toMatchObject({
      target: '../../../packages/openapi/dist/edge.yaml',
    });
  });

  it('sets output.target, client, and mode', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    const entry = config['workers-edge'];
    expect(entry?.output).toMatchObject({
      target: 'src/generated/orval/edge.zod.ts',
      client: 'zod',
      mode: 'single',
    });
  });

  it('does not set mock when mock is undefined', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    const output = config['workers-edge']?.output;
    expect(output).not.toHaveProperty('mock');
  });

  it('does not set override when mutator is undefined', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    const output = config['workers-edge']?.output;
    expect(output).not.toHaveProperty('override');
  });
});

// ---------------------------------------------------------------------------
// Frontend (fetch / tags-split) variant
// ---------------------------------------------------------------------------

describe('createOrvalConfig — frontend (fetch / tags-split)', () => {
  it('uses specName as the top-level config key', () => {
    const config = createOrvalConfig(FRONTEND_OPTIONS);
    expect(Object.keys(config)).toEqual(['frontend']);
  });

  it('sets input.target to the provided inputPath', () => {
    const config = createOrvalConfig(FRONTEND_OPTIONS);
    const entry = config['frontend'];
    expect(entry?.input).toMatchObject({
      target: '../packages/openapi/dist/frontend.yaml',
    });
  });

  it('sets output.target, client, and mode', () => {
    const config = createOrvalConfig(FRONTEND_OPTIONS);
    const entry = config['frontend'];
    expect(entry?.output).toMatchObject({
      target: 'src/shared/lib/api/index.ts',
      client: 'fetch',
      mode: 'tags-split',
    });
  });

  it('includes mock: true in output', () => {
    const config = createOrvalConfig(FRONTEND_OPTIONS);
    const output = config['frontend']?.output;
    expect(output).toMatchObject({ mock: true });
  });

  it('sets override.mutator with path and name', () => {
    const config = createOrvalConfig(FRONTEND_OPTIONS);
    const output = config['frontend']?.output;
    expect(output).toMatchObject({
      override: {
        mutator: {
          path: 'src/shared/lib/api/openapi-client.ts',
          name: 'customInstance',
        },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Mobile (react-query / tags-split) variant — Path B
// ---------------------------------------------------------------------------

describe('createOrvalConfig — mobile (react-query / tags-split)', () => {
  const MOBILE_OPTIONS: CreateOrvalConfigOptions = {
    specName: 'workers-api',
    inputPath: '/repo/packages/openapi/dist/edge.yaml',
    output: '/repo/mobile/app/src/generated/clients/workers-api',
    mode: 'tags-split',
    client: 'react-query',
    mutator: {
      path: '/repo/mobile/app/src/generated/clients/workers-api/client.ts',
      name: 'customInstance',
    },
  };

  it('passes client: react-query through to output', () => {
    const output = createOrvalConfig(MOBILE_OPTIONS)['workers-api']?.output;
    expect(output).toMatchObject({ client: 'react-query', mode: 'tags-split' });
  });

  it('keeps the customInstance mutator so hooks route through the fetch layer', () => {
    const output = createOrvalConfig(MOBILE_OPTIONS)['workers-api']?.output;
    expect(output).toMatchObject({
      override: {
        mutator: {
          path: '/repo/mobile/app/src/generated/clients/workers-api/client.ts',
          name: 'customInstance',
        },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Complete shape assertion (workers variant)
// ---------------------------------------------------------------------------

describe('createOrvalConfig — complete output shape', () => {
  it('produces the exact complete config shape for the workers zod/single variant', () => {
    const config = createOrvalConfig({
      specName: 'workers-edge',
      inputPath: '../../packages/openapi/dist/edge.yaml',
      output: 'src/generated/orval/edge.zod.ts',
      mode: 'single',
      client: 'zod',
    });
    expect(config).toStrictEqual({
      'workers-edge': {
        input: { target: '../../packages/openapi/dist/edge.yaml' },
        output: {
          target: 'src/generated/orval/edge.zod.ts',
          client: 'zod',
          mode: 'single',
        },
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Edge cases
// ---------------------------------------------------------------------------

describe('createOrvalConfig — edge cases', () => {
  it('explicit mock: false is included in output', () => {
    const config = createOrvalConfig({
      ...WORKERS_OPTIONS,
      mock: false,
    });
    const output = config['workers-edge']?.output;
    expect(output).toHaveProperty('mock', false);
  });

  it('different specNames produce different config keys', () => {
    const a = createOrvalConfig({ ...WORKERS_OPTIONS, specName: 'alpha' });
    const b = createOrvalConfig({ ...WORKERS_OPTIONS, specName: 'beta' });
    expect(Object.keys(a)).toEqual(['alpha']);
    expect(Object.keys(b)).toEqual(['beta']);
  });

  it('is deterministic — two calls with identical options return equal objects', () => {
    const first = createOrvalConfig(FRONTEND_OPTIONS);
    const second = createOrvalConfig(FRONTEND_OPTIONS);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });

  it('generateParamAndBodySchemas: true sets override.zod.generate in output', () => {
    const config = createOrvalConfig({
      ...WORKERS_OPTIONS,
      generateParamAndBodySchemas: true,
    });
    const output = config['workers-edge']?.output;
    expect(output).toMatchObject({
      override: { zod: { generate: { param: true, body: true } } },
    });
  });

  it('generateParamAndBodySchemas omitted does not set override.zod in output', () => {
    const config = createOrvalConfig(WORKERS_OPTIONS);
    const output = config['workers-edge']?.output;
    expect(output).not.toHaveProperty('override');
  });
});
