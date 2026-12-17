import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { apiError, type ApiError, type ErrorCode, type ErrorPayloads } from '@trading-journal/shared';

/**
 * An application error carrying a translatable {@link ApiError} (code + data).
 * The API never returns user-facing prose — the frontend renders the code with
 * the active locale (the i18n contract).
 */
export class AppException extends Error {
  constructor(public readonly apiError: ApiError) {
    super(apiError.code);
    this.name = 'AppException';
  }

  static of<K extends ErrorCode>(code: K, data: ErrorPayloads[K], httpStatus = 400): AppException {
    return new AppException(apiError(code, data, httpStatus));
  }
}

/** Serializes every error into `{ error: { code, data, httpStatus } }`. */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<FastifyReply>();

    let body: ApiError;
    if (exception instanceof AppException) {
      body = exception.apiError;
    } else if (exception instanceof HttpException) {
      const status = exception.getStatus();
      body =
        status >= 500
          ? apiError('error.internal', {}, status)
          : apiError('error.validation', { field: exception.message }, status);
    } else {
      // eslint-disable-next-line no-console
      console.error('Unhandled error:', exception);
      body = apiError('error.internal', {}, 500);
    }

    void reply.status(body.httpStatus).send({ error: body });
  }
}
