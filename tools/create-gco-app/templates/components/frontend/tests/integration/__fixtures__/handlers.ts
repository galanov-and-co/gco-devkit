/**
 * MSW request handlers for integration tests.
 *
 * Hand-written handlers for spec-inexpressible test-setup validation routes:
 * - /api/users — template-validation tests exercise MSW setup; not in the OpenAPI spec
 * - /api/server-error — error-handling demonstration; not in the OpenAPI spec
 * - /api/slow-response — timing/async demonstration; not in the OpenAPI spec
 */
import { http, HttpResponse } from 'msw';

// Hand-written handlers for spec-inexpressible test-setup validation routes
const templateValidationHandlers = [
  http.get('/api/users', () => {
    return HttpResponse.json([
      { id: 1, name: 'John Doe', email: 'john@example.com' },
      { id: 2, name: 'Jane Smith', email: 'jane@example.com' },
    ]);
  }),

  http.get('/api/server-error', () => {
    return new HttpResponse(null, { status: 500 });
  }),

  http.get('/api/slow-response', async () => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return HttpResponse.json({ message: 'Slow response' });
  }),
];

export const handlers = [...templateValidationHandlers];
