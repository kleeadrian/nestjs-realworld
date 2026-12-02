import * as express from 'express';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { parse as parseQueryString } from 'node:querystring';
import { parsedMediaTypeOf } from './media-type';

const INVALID_JSON =
  "Body is not valid JSON but content-type is set to 'application/json'";
const EMPTY_JSON =
  "Body cannot be empty when content-type is set to 'application/json'";
const LENGTH_MISMATCH = 'Request body size did not match Content-Length';
const TOO_LARGE = 'Request body is too large';

/** body-parser and raw-body error types mapped to the API's messages. */
const READ_ERROR_MESSAGES: Record<string, string> = {
  'entity.too.large': TOO_LARGE,
  'request.size.invalid': LENGTH_MISMATCH,
};

export class BodyParseError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type BodyReadError = Error & { status: number; type: string };

function isBodyReadError(error: unknown): error is BodyReadError {
  if (!(error instanceof Error)) return false;
  const { status, type } = error as Partial<BodyReadError>;
  return (
    typeof type === 'string' &&
    typeof status === 'number' &&
    status >= 400 &&
    status < 500
  );
}

const hasOwn = (target: object, key: string) =>
  Object.prototype.hasOwnProperty.call(target, key);

/** Throws if a parsed JSON value would set `__proto__` or `constructor.prototype`. */
function assertNoPrototypePoisoning(value: unknown) {
  const pending = [value];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node !== 'object' || node === null) continue;
    if (hasOwn(node, '__proto__')) {
      throw new BodyParseError(400, INVALID_JSON);
    }
    const { constructor } = node as { constructor?: unknown };
    if (
      hasOwn(node, 'constructor') &&
      typeof constructor === 'object' &&
      constructor !== null &&
      hasOwn(constructor, 'prototype')
    ) {
      throw new BodyParseError(400, INVALID_JSON);
    }
    for (const child of Object.values(node)) {
      if (typeof child === 'object' && child !== null) pending.push(child);
    }
  }
}

function parseJson(req: Request, body: Buffer | undefined): unknown {
  if (body === undefined || body.length === 0) {
    // A bare `application/json` header without a body is treated as no body;
    // any other spelling of the JSON media type requires one.
    if (req.headers['content-type'] === 'application/json') return undefined;
    throw new BodyParseError(400, EMPTY_JSON);
  }
  let text = body.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new BodyParseError(400, INVALID_JSON);
  }
  assertNoPrototypePoisoning(value);
  return value;
}

function parseText(req: Request, body: Buffer | undefined) {
  const text = body?.toString('utf8') ?? '';
  // Invalid UTF-8 sequences decode to U+FFFD, which changes the byte length,
  // so such bodies are rejected as not matching their Content-Length.
  const contentLength = req.headers['content-length'];
  if (
    contentLength !== undefined &&
    Buffer.byteLength(text) !== Number(contentLength)
  ) {
    throw new BodyParseError(400, LENGTH_MISMATCH);
  }
  return text;
}

function parseBody(req: Request): unknown {
  const body: unknown = req.body;
  const buffer = Buffer.isBuffer(body) ? body : undefined;
  switch (parsedMediaTypeOf(req)) {
    case 'application/json':
      return parseJson(req, buffer);
    case 'text/plain':
      return parseText(req, buffer);
    case 'application/x-www-form-urlencoded':
      return parseQueryString(buffer?.toString('utf8') ?? '', '&', '=', {
        maxKeys: 0,
      });
    default:
      return body;
  }
}

/**
 * Reads JSON, URL-encoded and plain-text bodies up to `limit` bytes and
 * parses them as UTF-8, whatever charset the Content-Type names.
 */
export function readBody(limit: number): RequestHandler {
  const readRaw = express.raw({
    type: (req) => parsedMediaTypeOf(req) !== undefined,
    limit,
  });
  return (req, res, next) => {
    if (
      parsedMediaTypeOf(req) !== undefined &&
      Number(req.headers['content-length']) > limit
    ) {
      // Answer before reading anything: body-parser would otherwise drain the
      // whole declared body before responding. Closing the connection
      // discards whatever the client still sends.
      res.set('Connection', 'close');
      next(new BodyParseError(413, TOO_LARGE));
      return;
    }
    // Request bodies are never decompressed: Content-Encoding is hidden from
    // body-parser while it reads, so compressed bytes are parsed as they are.
    const contentEncoding = req.headers['content-encoding'];
    delete req.headers['content-encoding'];
    readRaw(req, res, (error?: unknown) => {
      if (contentEncoding !== undefined) {
        req.headers['content-encoding'] = contentEncoding;
      }
      if (error !== undefined) {
        next(error);
        return;
      }
      try {
        req.body = parseBody(req);
      } catch (parseError) {
        next(parseError);
        return;
      }
      next();
    });
  };
}

/**
 * Sends body read and parse failures (malformed JSON, oversized or unreadable
 * bodies) as `{ statusCode, message }`, without the `error` field that Nest's
 * default handler would add.
 */
export function sendBodyError(
  error: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
) {
  let status: number;
  let message: string;
  if (error instanceof BodyParseError) {
    ({ status, message } = error);
  } else if (isBodyReadError(error)) {
    status = error.status;
    message = READ_ERROR_MESSAGES[error.type] ?? error.message;
  } else {
    next(error);
    return;
  }
  res.status(status).json({ statusCode: status, message });
}
