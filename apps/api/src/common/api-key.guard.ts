import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { AppConfigService, MIN_INGEST_KEY_LENGTH } from '../config/app-config.service';

/**
 * Constant-time SHA-256 comparison of two non-empty secret strings. Hashing both sides
 * normalizes length to 32 bytes so `timingSafeEqual` never leaks secret length.
 */
export function constantTimeSecretEquals(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * Guards all external provider ingestion & coordination endpoints (`/api/ingest/*` and
 * `/api/live/fills`) with a shared secret presented via `x-api-key` or
 * `Authorization: Bearer <key>`:
 *  - Closed by default (401) when `INGEST_API_KEY` is unset or shorter than
 *    `MIN_INGEST_KEY_LENGTH` (16 chars).
 *  - Rejects browser cross-origin calls (`Origin` header or `Sec-Fetch-Site: cross-site`)
 *    with 403 — data providers are CLI/container processes, never web pages.
 *  - Uses constant-time SHA-256 comparison to prevent timing side-channels.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);
  private warnedWeakKey = false;

  constructor(private readonly config: AppConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();

    // Block browser-initiated requests: external providers never send an Origin header.
    const origin = req.headers['origin'];
    const secFetchSite = req.headers['sec-fetch-site'];
    if (origin !== undefined || secFetchSite === 'cross-site') {
      throw new ForbiddenException('browser requests are not permitted on ingest endpoints');
    }

    const expected = this.config.ingestApiKey.trim();
    if (expected.length < MIN_INGEST_KEY_LENGTH) {
      if (expected.length > 0 && !this.warnedWeakKey) {
        this.warnedWeakKey = true;
        this.logger.warn(
          `INGEST_API_KEY is shorter than ${MIN_INGEST_KEY_LENGTH} characters; rejecting ingest requests until a strong key is configured.`,
        );
      }
      throw new UnauthorizedException('ingest api key not configured');
    }

    const headerKey = req.headers['x-api-key'];
    const auth = req.headers['authorization'];
    const bearer =
      typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : undefined;
    const rawProvided = (Array.isArray(headerKey) ? headerKey[0] : headerKey) ?? bearer;
    const provided = rawProvided?.trim() ?? '';

    if (!provided || !constantTimeSecretEquals(provided, expected)) {
      throw new UnauthorizedException('invalid api key');
    }
    return true;
  }
}
