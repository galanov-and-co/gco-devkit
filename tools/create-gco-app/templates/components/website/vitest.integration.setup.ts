import '@testing-library/jest-dom/vitest';
import { faker } from '@faker-js/faker';
import { setupServer } from 'msw/node';
import { vi, beforeAll, afterEach, afterAll } from 'vitest';

import { handlers } from './tests/integration/__fixtures__/handlers';
import './tests/setup/browser-mocks';

// Seed faker for deterministic tests
faker.seed(456); // Different seed from unit tests to avoid conflicts

// Setup MSW server
export const server = setupServer(...handlers);

beforeAll(() => {
  // Start MSW server
  server.listen({
    onUnhandledRequest: 'warn',
  });
});

afterEach(() => {
  // Reset handlers after each test
  server.resetHandlers();

  // Clear any timers
  vi.clearAllTimers();

  // Reset faker seed for consistent tests
  faker.seed(456);
});

afterAll(() => {
  // Close MSW server
  server.close();
});
