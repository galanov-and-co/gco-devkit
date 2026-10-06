// A media request as fal's endpoint takes it (D23): `prompt`; `images` as data URIs in `image_urls`; `size` as
// `image_size`; `effort` as `quality`. fal accepts a submit whatever its body and fails the job later, billing
// nothing (probes/fal-live-report.md A4), so what is known to be wrong is refused here, before any request. A
// reference image goes as a data URI: one of 3.1 MB was accepted live, so there is no upload route.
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
function typeOf(data: Uint8Array): string | undefined {
  if (starts(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(data, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(data, [0x52, 0x49, 0x46, 0x46]) && starts(data, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp';
  if (starts(data, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  return undefined;
}

/** The bytes a chunk of `String.fromCharCode` takes: a multiple of 3, so the chunks' base64 joins unpadded. */
const CHUNK = 0x6000;

/** Base64 without `Buffer`, which a Worker has only under a compatibility flag. */
function base64(data: Uint8Array): string {
  let out = '';
  for (let at = 0; at < data.length; at += CHUNK)
    out += btoa(String.fromCharCode(...data.subarray(at, at + CHUNK)));
  return out;
}

const present = (request: MediaRequest, field: Field): boolean =>
  field === 'prompt'
    ? typeof request.input.prompt === 'string' && request.input.prompt !== ''
    : (request.input.images?.length ?? 0) > 0;

/** The submit's JSON body. Throws `invalid` for a request the endpoint is known to refuse. */
export function falInput(request: MediaRequest): Record<string, unknown> {
  const { endpoint, effort, input } = request;
  for (const field of REQUIRED[endpoint] ?? [])
    if (!present(request, field)) throw new AgentError('invalid', `${endpoint} needs ${field}`);
  const images = input.images ?? [];
  if (images.length > MAX_IMAGES)
    throw new AgentError(
      'invalid',
      `${endpoint} takes at most ${String(MAX_IMAGES)} images; ${String(images.length)} were given`,
    );
  const urls = images.map((data, at) => {
    const type = typeOf(data);
    if (type === undefined)
      throw new AgentError('invalid', `image ${String(at)} is not a PNG, JPEG, WebP or GIF`);
    return `data:${type};base64,${base64(data)}`;
  });
  return {
    ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
    ...(urls.length === 0 ? {} : { image_urls: urls }),
    ...(input.size === undefined ? {} : { image_size: input.size }),
    ...(effort === undefined ? {} : { quality: effort }),
  };
}
