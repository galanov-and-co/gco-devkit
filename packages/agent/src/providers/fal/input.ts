// A media request as fal's endpoint takes it (D23): `prompt`; the references' URLs in `image_urls`; `size` as
// `image_size`; `effort` as `quality`; no `num_images`, which fal answers with one file when it is absent (D16 (a),
// decision 12). fal accepts a submit whatever its body and fails the job later, billing nothing
// (probes/fal-live-report.md A4), so what is known to be wrong is refused here, before any request. A reference is
// bytes, which the adapter uploads by fal's storage flow and signs for the submit, or an `https:` link, passed as it
// is (P3): the URLs `image_urls` carries are those, in the request's order.
import type { MediaRequest } from '../../contracts.js';
import { AgentError } from '../../errors.js';

/** The most reference images an endpoint takes (the endpoint's schema, probes/fal-report.md §8). */
const MAX_IMAGES = 16;

type Field = 'prompt' | 'images';

/** The fields an endpoint requires, for the endpoints the routing table names. */
const REQUIRED: Readonly<Record<string, readonly Field[]>> = {
  'openai/gpt-image-2.5/sunburst/edit': ['prompt', 'images'],
};

const starts = (data: Uint8Array, bytes: readonly number[], at = 0): boolean =>
  bytes.every((byte, index) => data[at + index] === byte);

/** An image's media type, read from its first bytes. */
export function imageType(data: Uint8Array): string | undefined {
  if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(data, [0x52, 0x49, 0x46, 0x46]) && starts(data, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  if (starts(data, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  return undefined;
}

const present = (request: MediaRequest, field: Field): boolean =>
  field === 'prompt'
    ? typeof request.input.prompt === 'string' && request.input.prompt !== ''
    : (request.input.images?.length ?? 0) > 0;

/**
 * Throws `invalid` for a request the endpoint is known to refuse: a required field missing, too many images, bytes
 * that are no image fal reads, or a link that is not `https:`. A link is never quoted: it may carry a signature.
 */
export function checkFalInput(request: MediaRequest): void {
  const { endpoint, input } = request;
  for (const field of REQUIRED[endpoint] ?? [])
    if (!present(request, field)) throw new AgentError('invalid', `${endpoint} needs ${field}`);
  const images = input.images ?? [];
  if (images.length > MAX_IMAGES)
    throw new AgentError(
      'invalid',
      `${endpoint} takes at most ${String(MAX_IMAGES)} images; ${String(images.length)} were given`,
    );
  for (const [at, image] of images.entries()) {
    if (image instanceof URL) {
      if (image.protocol !== 'https:')
        throw new AgentError('invalid', `image ${String(at)} is a link that is not https`);
    } else if (imageType(image) === undefined) {
      throw new AgentError('invalid', `image ${String(at)} is not a PNG, JPEG, WebP or GIF`);
    }
  }
}

/** The submit's JSON body, with `urls` the references' URLs in order. Throws `invalid` as `checkFalInput` does. */
export function falInput(request: MediaRequest, urls: readonly string[]): Record<string, unknown> {
  checkFalInput(request);
  const { effort, input } = request;
  return {
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(urls.length === 0 ? {} : { image_urls: [...urls] }),
    ...(input.size === undefined ? {} : { image_size: input.size }),
    ...(effort === undefined ? {} : { quality: effort }),
  };
}
