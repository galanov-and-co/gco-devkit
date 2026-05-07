import { describe, it, expect } from 'vitest';

import { sanitizeUrl } from './url-validator.js';

describe('sanitizeUrl()', () => {
  it('should accept valid http localhost URLs', () => {
    const validUrls = [
      { input: 'http://localhost:4321', expected: 'http://localhost:4321/' },
      { input: 'http://localhost:8080/', expected: 'http://localhost:8080/' },
      { input: 'http://localhost:3000/path', expected: 'http://localhost:3000/path' },
      {
        input: 'http://localhost:4321/path?query=value',
        expected: 'http://localhost:4321/path?query=value',
      },
    ];

    validUrls.forEach(({ input, expected }) => {
      const result = sanitizeUrl(input);
      expect(result).toBe(expected);
    });
  });

  it('should accept valid https localhost URLs', () => {
    const validUrls = [
      { input: 'https://localhost:4321', expected: 'https://localhost:4321/' },
      { input: 'https://localhost:8443/', expected: 'https://localhost:8443/' },
      { input: 'https://localhost:3000/secure', expected: 'https://localhost:3000/secure' },
    ];

    validUrls.forEach(({ input, expected }) => {
      const result = sanitizeUrl(input);
      expect(result).toBe(expected);
    });
  });

  it('should accept 127.0.0.1 hostname', () => {
    const validUrls = [
      { input: 'http://127.0.0.1:4321', expected: 'http://127.0.0.1:4321/' },
      { input: 'http://127.0.0.1:8080/', expected: 'http://127.0.0.1:8080/' },
      { input: 'https://127.0.0.1:4321/path', expected: 'https://127.0.0.1:4321/path' },
    ];

    validUrls.forEach(({ input, expected }) => {
      const result = sanitizeUrl(input);
      expect(result).toBe(expected);
    });
  });

  it('should reject invalid protocols', () => {
    const invalidProtocols = [
      'file:///path/to/file.html',
      'ftp://localhost:4321',
      'javascript:alert(1)',
      'data:text/html,<h1>test</h1>',
      'ws://localhost:4321',
    ];

    invalidProtocols.forEach((url) => {
      expect(() => {
        sanitizeUrl(url);
      }).toThrow('Invalid protocol');
    });
  });

  it('should reject non-localhost hostnames', () => {
    const invalidHostnames = [
      'http://example.com:4321',
      'http://192.168.1.1:4321',
      'http://10.0.0.1:4321',
      'https://malicious.com:4321',
      'http://[::1]:4321', // IPv6 loopback
    ];

    invalidHostnames.forEach((url) => {
      expect(() => {
        sanitizeUrl(url);
      }).toThrow('Only localhost URLs allowed');
    });
  });

  it('should reject invalid ports', () => {
    const invalidPorts = [
      'http://localhost:999', // Below PORT_MIN (1000)
      'http://localhost:65536', // Above PORT_MAX (65535)
      'http://localhost:99999',
      'http://localhost:0',
      'http://localhost:abc', // Non-numeric (will fail URL parsing)
    ];

    invalidPorts.forEach((url) => {
      expect(() => {
        sanitizeUrl(url);
      }).toThrow();
    });
  });

  it('should reject URLs without ports', () => {
    const invalidUrls = ['http://localhost', 'http://localhost/', 'https://127.0.0.1'];

    invalidUrls.forEach((url) => {
      expect(() => {
        sanitizeUrl(url);
      }).toThrow('Invalid port');
    });
  });

  it('should accept ports at boundary values', () => {
    const boundaryUrls = [
      { input: 'http://localhost:1000', expected: 'http://localhost:1000/' }, // PORT_MIN
      { input: 'http://localhost:65535', expected: 'http://localhost:65535/' }, // PORT_MAX
      { input: 'http://localhost:4321', expected: 'http://localhost:4321/' }, // Common port
    ];

    boundaryUrls.forEach(({ input, expected }) => {
      const result = sanitizeUrl(input);
      expect(result).toBe(expected);
    });
  });

  it('should normalize URLs correctly', () => {
    const url = 'http://localhost:4321/path/../normalized';
    const result = sanitizeUrl(url);

    expect(result).toBe('http://localhost:4321/normalized');
  });

  it('should preserve query parameters', () => {
    const url = 'http://localhost:4321/page?foo=bar&baz=qux';
    const result = sanitizeUrl(url);

    expect(result).toBe(url);
  });

  it('should preserve hash fragments', () => {
    const url = 'http://localhost:4321/page#section';
    const result = sanitizeUrl(url);

    expect(result).toBe(url);
  });
});
