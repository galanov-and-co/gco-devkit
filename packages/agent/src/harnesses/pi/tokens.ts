// The input tokens of a chat request the adapter built, counted by the package: what a failed attempt is estimated
// from when it was sent and cut before the provider stated a figure (decision 22). Pi has no counter.
//
// The count is an estimate, not a tokenizer's: the characters of what the model reads of the request (its messages
// without their pictures, its tools and its response format, as JSON) at `charsPerToken`, and each picture given as
// bytes at `picturePixelsPerToken`, whatever detail it names. A request carrying a picture the adapter cannot size,
// one given as a link or bytes that are no known picture, has no count: a text-only one would understate it.
import type { Pictures } from './attempt.js';
import { pictureSize } from './picture-size.js';
import { defaults } from '../../declarations/defaults.js';

interface ChatPayload {
  readonly messages?: unknown;
  readonly tools?: unknown;
  readonly response_format?: unknown;
}

/** A message's content without its picture parts, which are counted by their pixels. */
function withoutPictures(message: unknown): unknown {
  const content = (message as { content?: unknown } | null)?.content;
  if (!Array.isArray(content)) return message;
  return {
    ...(message as object),
    content: content.filter((part) => (part as { type?: unknown } | null)?.type !== 'image_url'),
  };
}

/** The tokens of one picture given as bytes, or undefined for bytes whose size cannot be read. */
function pictureTokens(data: Uint8Array): number | undefined {
  const size = pictureSize(data);
  if (size === undefined) return undefined;
  return Math.ceil((size.width * size.height) / defaults.picturePixelsPerToken);
}

/** The input tokens of `payload`, whose pictures were `pictures`; undefined when they cannot be counted. */
export function inputTokens(payload: unknown, pictures: Pictures): number | undefined {
  const { messages, tools, response_format: format } = (payload ?? {}) as ChatPayload;
  if (!Array.isArray(messages) || pictures.linked) return undefined;
  const text =
    JSON.stringify(messages.map(withoutPictures)) +
    (tools === undefined ? '' : JSON.stringify(tools)) +
    (format === undefined ? '' : JSON.stringify(format));
  let tokens = Math.ceil(text.length / defaults.charsPerToken);
  for (const picture of pictures.bytes) {
    const counted = picture.kind === 'bytes' ? pictureTokens(picture.data) : undefined;
    if (counted === undefined) return undefined;
    tokens += counted;
  }
  return tokens;
}
