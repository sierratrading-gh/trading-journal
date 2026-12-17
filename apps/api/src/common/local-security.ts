import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { AppConfigService } from '../config/app-config.service';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1', 'app', 'host.docker.internal']);
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Extract the lowercase hostname (stripping `:port`, preserving `[::1]` or `::1`). */
export function extractHostname(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const trimmed = hostHeader.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    return close >= 0 ? trimmed.slice(0, close + 1) : trimmed;
  }
  // Plain IPv6 without port vs host:port
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon >= 0 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon);
  }
  return trimmed;
}

/**
 * Validate the `Host` header against loopback/Compose defaults + explicitly configured
 * hosts (`WEB_ORIGIN` and `ALLOWED_HOSTS`). Prevents DNS-rebinding attacks where a
 * malicious domain resolves to `127.0.0.1` in a victim's browser.
 */
export function isAllowedHost(hostHeader: string | undefined, extraAllowedHosts: readonly string[] = []): boolean {
  const host = extractHostname(hostHeader);
  if (!host) return false;
  if (LOCAL_HOSTNAMES.has(host)) return true;
  return extraAllowedHosts.some((h) => h.trim().toLowerCase() === host);
}

/**
 * Validate a browser `Origin` header on state-changing UI requests (or WebSocket upgrades):
 * permits same-origin (`http(s)://<host>`), loopback equivalents (`localhost` / `127.0.0.1` / `[::1]`
 * on the API port or configured `webOrigin`), and any explicitly configured `webOrigin`.
 * Rejects cross-site origins (`https://evil.example`) to prevent drive-by localhost CSRF.
 */
export function isAllowedBrowserOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  webOrigin: string,
  apiPort: number,
  extraAllowedHosts: readonly string[] = [],
): boolean {
  if (!originHeader) return true; // Non-browser clients / same-origin GETs omit Origin
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  // Exact match against configured WEB_ORIGIN (e.g. Vite dev server http://localhost:5173).
  try {
    const web = new URL(webOrigin);
    if (parsed.origin === web.origin) return true;
    // Allow 127.0.0.1 <-> localhost equivalence on the Vite dev port too.
    if (LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase()) && LOCAL_HOSTNAMES.has(web.hostname.toLowerCase())) {
      const parsedPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
      const webPort = web.port || (web.protocol === 'https:' ? '443' : '80');
      if (parsedPort === webPort) return true;
    }
  } catch {
    // ignore malformed webOrigin
  }

  // Exact match against the request's own Host header (same-origin SPA served by API).
  if (hostHeader && parsed.host.toLowerCase() === hostHeader.trim().toLowerCase()) {
    return isAllowedHost(hostHeader, extraAllowedHosts);
  }

  // Loopback equivalence on the API's own port.
  if (LOCAL_HOSTNAMES.has(parsed.hostname.toLowerCase())) {
    const parsedPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
    if (parsedPort === apiPort) return true;
  }

  return false;
}

/**
 * Register baseline security headers, DNS-rebinding `Host` checks, and cross-site
 * request protection on the Fastify instance.
 */
export function registerLocalSecurity(app: NestFastifyApplication, config: AppConfigService): void {
  const fastify = app.getHttpAdapter().getInstance();
  const extraHosts = config.allowedHosts;

  fastify.addHook('onRequest', (request, reply, done) => {
    void reply.header('X-Content-Type-Options', 'nosniff');
    void reply.header('X-Frame-Options', 'DENY');
    void reply.header('Referrer-Policy', 'same-origin');

    const host = request.headers.host;
    if (!isAllowedHost(host, extraHosts)) {
      void reply.status(403).send({ statusCode: 403, message: 'Forbidden host' });
      return;
    }

    const url = request.url ?? '';
    const isIngestRoute = url.startsWith('/api/ingest/') || url === '/api/ingest' || url.startsWith('/api/live/');
    if (!isIngestRoute && MUTATING_METHODS.has(request.method.toUpperCase())) {
      const secFetchSite = request.headers['sec-fetch-site'];
      if (secFetchSite === 'cross-site') {
        void reply.status(403).send({ statusCode: 403, message: 'Cross-site request blocked' });
        return;
      }
      const origin = typeof request.headers.origin === 'string' ? request.headers.origin : undefined;
      if (!isAllowedBrowserOrigin(origin, host, config.webOrigin, config.port, extraHosts)) {
        void reply.status(403).send({ statusCode: 403, message: 'Forbidden origin' });
        return;
      }
    }

    done();
  });
}
