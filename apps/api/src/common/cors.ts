import type { FastifyCorsOptions } from '@fastify/cors';

/**
 * Explicit HTTP methods allowed for cross-origin requests in native dev.
 *
 * `@fastify/cors` v11 defaults `methods` to `GET,HEAD,POST`, which causes
 * browser preflight requests for `PUT`, `PATCH`, and `DELETE` to fail.
 */
export const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function buildCorsOptions(webOrigin: string): FastifyCorsOptions {
  return {
    origin: webOrigin,
    credentials: true,
    methods: CORS_METHODS,
  };
}
