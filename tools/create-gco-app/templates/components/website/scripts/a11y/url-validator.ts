import { VALIDATION } from './constants.js';

/**
 * Validate and normalize a localhost URL for accessibility checks.
 * Only http(s) with localhost or 127.0.0.1 and a valid port are allowed.
 */
export const sanitizeUrl = (url: string): string => {
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Invalid URL: ${url} - Invalid protocol`);
  }
  if (parsedUrl.hostname !== 'localhost' && parsedUrl.hostname !== '127.0.0.1') {
    throw new Error(`Invalid URL: ${url} - Only localhost URLs allowed`);
  }
  const port = parseInt(parsedUrl.port);
  if (!Number.isInteger(port) || port < VALIDATION.PORT_MIN || port > VALIDATION.PORT_MAX) {
    throw new Error(`Invalid URL: ${url} - Invalid port`);
  }
  return parsedUrl.toString();
};
