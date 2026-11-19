import '@testing-library/jest-dom/vitest';
import { faker } from '@faker-js/faker';

import './tests/setup/browser-mocks';

// Seed faker for deterministic tests
faker.seed(123);
