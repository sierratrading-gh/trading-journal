import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { buildCorsOptions, CORS_METHODS } from '../src/common/cors';

describe('CORS configuration', () => {
  it.each(CORS_METHODS)('allows %s in CORS preflight', async (method) => {
    const app = Fastify();
    await app.register(cors, buildCorsOptions('http://localhost:5173'));
    app.all('/api/settings', async () => ({ ok: true }));

    try {
      const res = await app.inject({
        method: 'OPTIONS',
        url: '/api/settings',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': method,
        },
      });

      expect(res.statusCode).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
      const allowed = String(res.headers['access-control-allow-methods'] ?? '')
        .split(',')
        .map((m) => m.trim().toUpperCase());
      expect(allowed).toContain(method);
    } finally {
      await app.close();
    }
  });
});
