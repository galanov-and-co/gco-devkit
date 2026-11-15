import { describe, expect, it } from 'vitest';

import { composeHostPortVars, freeComposeHostPorts, freeLoopbackPorts } from './free-port.js';

const COMPOSE = `
services:
  traefik:
    ports:
      - "\${HOST_PORT:-3000}:80"
  postgres-main:
    ports:
      - "\${HOST_POSTGRES_MAIN_PORT:-5432}:5432"
  postgres-audit:
    ports:
      - "\${HOST_POSTGRES_AUDIT_PORT:-5433}:5432"
  worker-api:
    environment:
      HOST_PORT_NOTE: "\${HOST_PORT:-3000}"
      UNRELATED: "\${API_PORT:-8080}"
`;

describe('composeHostPortVars', () => {
  it('names every HOST_…PORT interpolation once, in first-use order', () => {
    expect(composeHostPortVars(COMPOSE)).toEqual([
      'HOST_PORT',
      'HOST_POSTGRES_MAIN_PORT',
      'HOST_POSTGRES_AUDIT_PORT',
    ]);
  });

  it('finds none in a file that publishes none', () => {
    expect(composeHostPortVars('services:\n  app:\n    image: x\n')).toEqual([]);
  });
});

describe('free ports', () => {
  it('hands out distinct ports, none of them a compose default', async () => {
    const ports = await freeLoopbackPorts(8);
    expect(new Set(ports).size).toBe(8);
    for (const port of ports) expect([3000, 4321, 5432]).not.toContain(port);
  });

  it('maps each compose variable to its own free port', async () => {
    const env = await freeComposeHostPorts(COMPOSE);
    expect(Object.keys(env)).toEqual(['HOST_PORT', 'HOST_POSTGRES_MAIN_PORT', 'HOST_POSTGRES_AUDIT_PORT']);
    expect(new Set(Object.values(env)).size).toBe(3);
    for (const value of Object.values(env)) expect(value).toMatch(/^\d+$/);
  });
});
