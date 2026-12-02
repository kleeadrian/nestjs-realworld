import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { Request } from 'express';
import {
  METHODS_WITHOUT_BODY,
  SUPPORTED_MEDIA_TYPES,
  mediaTypeOf,
} from './media-type';

const unsupportedMediaType = () =>
  new UnsupportedMediaTypeException({
    statusCode: 415,
    message: 'Unsupported Media Type',
  });

/**
 * Rejects requests whose body cannot be parsed with 415, before route guards
 * run. Express skips bodies it has no parser for, so without this check such
 * requests would reach handlers with an empty body.
 */
@Injectable()
export class SupportedContentTypeGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { method, headers } = context.switchToHttp().getRequest<Request>();
    if (METHODS_WITHOUT_BODY.has(method)) return true;

    const contentType = headers['content-type'];
    if (contentType === undefined) {
      const contentLength = headers['content-length'];
      const hasBody =
        headers['transfer-encoding'] !== undefined ||
        (contentLength !== undefined && contentLength !== '0');
      if (hasBody) throw unsupportedMediaType();
      return true;
    }

    const mediaType = mediaTypeOf(contentType);
    if (mediaType === undefined || !SUPPORTED_MEDIA_TYPES.has(mediaType)) {
      throw unsupportedMediaType();
    }
    return true;
  }
}
