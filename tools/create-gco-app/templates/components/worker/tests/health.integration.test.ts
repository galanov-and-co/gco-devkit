import { describe, expect, it } from 'vitest';

import app from '@/index';

function createMockDbBinding(): D1Database {
  return {
    withSession: () => ({ _tag: 'D1Session' }) as unknown as D1Database,
  } as unknown as D1Database;
}

describe('health integration', () => {
  it('serves /edge/health end-to-end with validation middleware enabled', async () => {
    const res = await app.request('/edge/health', undefined, { DB: createMockDbBinding() });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      status: 'healthy',
      version: 'dev',
    });
  });
});
