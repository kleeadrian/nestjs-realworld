import { IncomingMessage } from 'node:http';

export const METHODS_WITHOUT_BODY = new Set(['GET', 'HEAD', 'TRACE']);

export const SUPPORTED_MEDIA_TYPES = new Set([
  'application/json',
  'application/x-www-form-urlencoded',
  'text/plain',
]);

const TOKEN = "[\\w!#$%&'*+.^`|~-]+";
const MEDIA_TYPE = new RegExp(`^${TOKEN}/${TOKEN}$`);

/** Returns the lower-case `type/subtype` of a Content-Type header, if valid. */
export function mediaTypeOf(contentType: string | undefined) {
  if (contentType === undefined) return undefined;
  const mediaType = contentType.split(';', 1)[0].trim().toLowerCase();
  return MEDIA_TYPE.test(mediaType) ? mediaType : undefined;
}

/**
 * Returns the supported media type of the request body, or undefined when the
 * body is not parsed, including for methods whose bodies the API ignores.
 */
export function parsedMediaTypeOf(req: IncomingMessage) {
  if (METHODS_WITHOUT_BODY.has(req.method ?? '')) return undefined;
  const mediaType = mediaTypeOf(req.headers['content-type']);
  return mediaType !== undefined && SUPPORTED_MEDIA_TYPES.has(mediaType)
    ? mediaType
    : undefined;
}
