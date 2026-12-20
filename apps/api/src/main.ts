import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { apiError } from '@trading-journal/shared';
import { AppModule } from './app.module';
import { AppConfigService } from './config/app-config.service';
import { AppExceptionFilter } from './common/app-error';
import { buildCorsOptions } from './common/cors';
import { registerLocalSecurity } from './common/local-security';

async function bootstrap(): Promise<void> {
  // 32 MB JSON body limit comfortably fits a full 24h session of 1s bars (~86,400 rows)
  // while protecting the process from unbounded payloads.
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 32 * 1024 * 1024 }),
  );

  // CSV uploads. 100 MB cap covers multi-year fill exports.
  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });

  const config = app.get(AppConfigService);
  registerLocalSecurity(app, config);

  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.useGlobalFilters(new AppExceptionFilter());

  app.enableCors(buildCorsOptions(config.webOrigin));

  // Production (Docker): serve the built SPA from the same origin as the API, so
  // there is no CORS and SSE streams cleanly (the frontend ships with an empty
  // VITE_API_BASE_URL → relative `/api`). Skipped in dev, where Vite owns the
  // frontend and no build is present.
  await serveWebClient(app);

  await app.listen({ port: config.port, host: config.bindHost });
  // eslint-disable-next-line no-console
  console.log(`Trading Journal API listening on http://${config.bindHost}:${config.port}/api`);
}

/**
 * Mount the static React build (apps/web/dist) and fall back to its index.html for
 * client-side routes. `wildcard: false` registers a route per real asset file (no
 * '/*' of its own), so the catch-all below owns the fallback: deep links like
 * /trades/123 match no asset and no /api route, so they get the SPA shell — while
 * unknown /api/* paths keep the app's JSON error envelope rather than leaking HTML.
 *
 * A real catch-all route is used rather than `setNotFoundHandler`, because NestJS
 * registers its own not-found handler during init and Fastify allows only one.
 * The catch-all coexists with Nest's `/api/*` routes (find-my-way: most specific
 * wins), so it only ever fires for genuinely unmatched paths.
 */
async function serveWebClient(app: NestFastifyApplication): Promise<void> {
  const webDist = join(process.cwd(), '..', 'web', 'dist');
  if (!existsSync(join(webDist, 'index.html'))) return;

  await app.register(fastifyStatic, { root: webDist, wildcard: false });

  const fastify = app.getHttpAdapter().getInstance();
  fastify.get('/*', (request, reply) => {
    if (request.url.startsWith('/api')) {
      void reply.status(404).send({ error: apiError('error.notFound', { resource: request.url }, 404) });
      return;
    }
    void reply.sendFile('index.html');
  });
}

void bootstrap();
