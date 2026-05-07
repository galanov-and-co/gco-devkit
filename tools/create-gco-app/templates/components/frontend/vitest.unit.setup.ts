import '@testing-library/jest-dom';
import { faker } from '@faker-js/faker';

import './tests/setup/browser-mocks';

// Seed faker for deterministic tests
faker.seed(123);
