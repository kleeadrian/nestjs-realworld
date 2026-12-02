import { NextFunction, Request, Response } from 'express';

/**
 * Stops res.send from turning responses into 304s. With ETags disabled,
 * Express still treats `If-None-Match: *` as a cache hit for every GET.
 * Static assets are unaffected: serve-static evaluates freshness itself.
 */
export function disableConditionalResponses(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  Object.defineProperty(req, 'fresh', { value: false });
  next();
}

/**
 * Answers OPTIONS requests that are not CORS preflights with 400. The cors
 * middleware would otherwise treat every OPTIONS request as a preflight.
 */
export function rejectInvalidPreflight(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (
    req.method === 'OPTIONS' &&
    (!req.headers.origin || !req.headers['access-control-request-method'])
  ) {
    // Express's res.set and res.send would add a charset to the Content-Type.
    const body = 'Invalid Preflight Request';
    res.statusCode = 400;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Content-Length', String(body.length));
    res.end(body);
    return;
  }
  next();
}
