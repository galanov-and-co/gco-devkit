// The media type of a picture given as bytes (P6): `image/<subtype>` and nothing after it. A harness writes the
// type into what it sends (a data URL, a `media_type` field, the content it stores), so a parameter, a separator or
// another type there would be the host's string read as part of the request.

const IMAGE_TYPE = /^image\/[a-z0-9][a-z0-9.+-]*$/i;

/** Whether `value` is an `image/*` media type with no parameter. */
export const isImageType = (value: unknown): value is string =>
  typeof value === 'string' && IMAGE_TYPE.test(value);
