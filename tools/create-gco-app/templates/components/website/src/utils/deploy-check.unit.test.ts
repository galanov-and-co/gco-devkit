import { beforeEach, describe, expect, it, vi } from 'vitest';

import { logDeployCheck } from './deploy-check.ts';

const info = vi.hoisted(() => vi.fn());
vi.mock('@galanov-and-co/workers-logging', () => ({ log: { info } }));

function visit(mark?: string) {
  logDeployCheck(
    new Request(
      'https://example.test/',
      mark === undefined ? {} : { headers: { 'x-deploy-check': mark } },
    ),
  );
}

describe('the line the deploy verification looks for', () => {
  beforeEach(() => info.mockClear());

  it("carries the check's mark", () => {
    visit('19283746551-2');
    expect(info).toHaveBeenCalledExactlyOnceWith('deploy_check', { mark: '19283746551-2' });
  });

  it.each([
    undefined,
    '',
    'hello',
    '19283746551',
    '19283746551-2 buy now',
    'x 19283746551-2',
    '19283746551-2, 19283746551-2',
    '123456789012345678901-1',
  ])('is not written for the header %j', (mark) => {
    visit(mark);
    expect(info).not.toHaveBeenCalled();
  });
});
