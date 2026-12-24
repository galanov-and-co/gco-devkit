import type { NewMessage, RawMessage } from './cloudflare.js';

export function contentType(message: RawMessage): string {
  return message.metadata?.['CF-Content-Type'] ?? 'unknown';
}

/** The message as it was written, ready to be written again, or `undefined` if that can't be told from what came. */
export function asWritten(message: RawMessage): NewMessage | undefined {
  const type = contentType(message);
  if (type === 'text') return { body: message.body, content_type: 'text' };
  if (type !== 'json') return undefined;
  for (const read of [fromBase64, (body: string) => body]) {
    // Cloudflare's docs say that a JSON body comes in base64, but their example shows the JSON itself.
    try {
      return { body: JSON.parse(read(message.body)) as unknown, content_type: 'json' };
    } catch {
      // Not in this form.
    }
  }
  return undefined;
}

function fromBase64(body: string): string {
  const bytes = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
