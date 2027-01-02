// One model request of the Pi harness, as the provider wrapper sees it (provider.ts): the pictures of its payload
// and the record it leaves on Pi's final message.
//
// Pi's image content holds base64 data and a media type, nothing more, so a picture's link and its `detail`
// ride in that media type as parameters, and Pi stores and resends them unread: a link as
// `text/uri-list[;detail=…]` with its href as the data, bytes as `<type>[;detail=…]`. The wrapper's `onPayload`
// reads them back from each `image_url` part of the built request: a link is sent as its href, bytes go up by the
// provider's flow when the access has one and are sent as the link it gives, else inline, and the detail is written
// into `image_url.detail`. Nothing of this reaches a request in its encoded form. Only a part's `data` and
// `detail` choose the encoding: the media type a host gives for bytes is written only when it is an `image/*`
// type with no parameter, which the core requires of it, and as `application/octet-stream` otherwise, so no
// string there is read back as a link or a detail.
//
// The record is a Pi diagnostic on the final message (`diagnostics`, Pi's own slot), so Pi's transcript keeps it and
// the session reads it at `message_end`: what failed the request before it was sent, by the package's error kind,
// and what the request cost and by whose figure.
import type { ImageContent } from '@earendil-works/pi-ai';
import {
  AgentError,
  ERROR_KINDS,
  type ErrorKind,
  type ErrorReason,
  type ImagePart,
  isImageType,
  type PictureLink,
} from '@galanov-and-co/agent/harness';

/** The media type a picture given as a link is carried under in Pi's image content. */
const LINK_TYPE = 'text/uri-list';
/** The media type bytes are carried under when theirs is not an `image/*` type with no parameter. */
const OPAQUE_TYPE = 'application/octet-stream';
/** The diagnostic type of the package's record of one request. */
export const ATTEMPT_DIAGNOSTIC = 'agent.attempt';

/** A picture part as Pi's image content. */
export function imageContent(part: ImagePart): ImageContent {
  const detail = part.detail === undefined ? '' : `;detail=${part.detail}`;
  if (part.data instanceof URL)
    return {
      type: 'image',
      mimeType: `${LINK_TYPE}${detail}`,
      data: Buffer.from(part.data.href, 'utf8').toString('base64'),
    };
  return {
    type: 'image',
    mimeType: `${isImageType(part.mediaType) ? part.mediaType : OPAQUE_TYPE}${detail}`,
    data: Buffer.from(part.data).toString('base64'),
  };
}

/** A picture read back from an `image_url` part. */
export type Picture =
  | { readonly kind: 'link'; readonly url: string; readonly detail?: string | undefined }
  | {
      readonly kind: 'bytes';
      readonly mediaType: string;
      readonly data: Uint8Array;
      readonly base64: string;
      readonly detail?: string | undefined;
    };

const DATA_URL = /^data:([^;,]+)((?:;[^;,]*)*);base64,(.*)$/s;

/** The picture an `image_url` URL Pi built carries, or undefined for one that is not a data URL. */
export function pictureOf(url: string): Picture | undefined {
  const match = DATA_URL.exec(url);
  if (match === null) return undefined;
  const [, mediaType, parameters, base64] = match as unknown as [string, string, string, string];
  const detail = /;detail=(low|high)(?=;|$)/.exec(parameters)?.[1];
  if (mediaType === LINK_TYPE)
    return { kind: 'link', url: Buffer.from(base64, 'base64').toString('utf8'), detail };
  return {
    kind: 'bytes',
    mediaType,
    data: new Uint8Array(Buffer.from(base64, 'base64')),
    base64,
    detail,
  };
}

interface ImageUrlPart {
  type: 'image_url';
  image_url: { url: string; detail?: string };
}

/** Every `image_url` part of a chat payload's messages. */
function imageParts(payload: unknown): ImageUrlPart[] {
  const messages = (payload as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.flatMap((message: unknown) => {
    const content = (message as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return [];
    return content.filter(
      (part: unknown): part is ImageUrlPart =>
        (part as { type?: unknown } | null)?.type === 'image_url' &&
        typeof (part as ImageUrlPart).image_url?.url === 'string',
    );
  });
}

/** What a request's pictures were, for its cost (provider.ts). */
export interface Pictures {
  /** Every picture given as bytes, before any upload. */
  readonly bytes: Picture[];
  /** Whether any picture was given as a link. */
  linked: boolean;
}

/**
 * Rewrites each picture of `payload` in place as the request sends it: a link as its href, bytes as the link
 * `link` makes of them or inline, each with its detail. Rejects with `link`'s error.
 */
export async function sendPictures(
  payload: unknown,
  how: { readonly link?: PictureLink | undefined; readonly signal?: AbortSignal | undefined },
): Promise<Pictures> {
  const seen: Pictures = { bytes: [], linked: false };
  for (const part of imageParts(payload)) {
    const picture = pictureOf(part.image_url.url);
    if (picture === undefined) continue;
    let url: string;
    if (picture.kind === 'link') {
      seen.linked = true;
      url = picture.url;
    } else {
      seen.bytes.push(picture);
      url =
        how.link === undefined
          ? `data:${picture.mediaType};base64,${picture.base64}`
          : (await how.link({ data: picture.data, mediaType: picture.mediaType }, how.signal)).href;
    }
    part.image_url = { url, ...(picture.detail === undefined ? {} : { detail: picture.detail }) };
  }
  return seen;
}

/** What one request cost: the provider's own figure, the package's estimate, or neither. */
export type AttemptCost =
  | { readonly source: 'reported' | 'estimated'; readonly usd: number }
  | { readonly source: 'unknown' };

/** The package's record of one request, as its diagnostic's details hold it. */
export interface AttemptRecord {
  /** What the request cost; absent for a request that never left. */
  readonly cost?: AttemptCost;
  /** What failed the request before Pi sent it, by the package's kind. */
  readonly failure?: {
    readonly kind: ErrorKind;
    readonly message: string;
    readonly reason?: ErrorReason;
  };
}

interface Diagnosed {
  diagnostics?: { type: string; timestamp: number; details?: Record<string, unknown> }[];
}

/** Puts `record` on `message` as the package's diagnostic. */
export function writeRecord(message: Diagnosed, record: AttemptRecord): void {
  message.diagnostics = [
    ...(message.diagnostics ?? []).filter((each) => each.type !== ATTEMPT_DIAGNOSTIC),
    { type: ATTEMPT_DIAGNOSTIC, timestamp: Date.now(), details: { ...record } },
  ];
}

/** The package's record on a message, or undefined. */
export function readRecord(message: unknown): AttemptRecord | undefined {
  const diagnostics = (message as Diagnosed | null)?.diagnostics;
  const details = Array.isArray(diagnostics)
    ? diagnostics.find((each) => each.type === ATTEMPT_DIAGNOSTIC)?.details
    : undefined;
  return details;
}

/** The cost a record names, or undefined for none or one that is not the package's. */
export function costOf(record: AttemptRecord | undefined): AttemptCost | undefined {
  const cost = record?.cost as { source?: unknown; usd?: unknown } | undefined;
  if (cost?.source === 'unknown') return { source: 'unknown' };
  if (
    (cost?.source === 'reported' || cost?.source === 'estimated') &&
    typeof cost.usd === 'number' &&
    Number.isFinite(cost.usd)
  )
    return { source: cost.source, usd: cost.usd };
  return undefined;
}

/** The error a record's failure names, or undefined. */
export function failureOf(record: AttemptRecord | undefined): AgentError | undefined {
  const failure = record?.failure;
  if (failure === undefined || !(ERROR_KINDS as readonly string[]).includes(failure.kind))
    return undefined;
  return new AgentError(
    failure.kind,
    failure.message,
    failure.reason === undefined ? {} : { reason: failure.reason },
  );
}
