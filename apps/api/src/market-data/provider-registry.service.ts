import { Injectable } from '@nestjs/common';
import { Observable, Subject } from 'rxjs';
import type {
  ConnectedProviderDto,
  ProviderHealthStatus,
  ProviderKind,
} from '@trading-journal/shared';
import { EventsService } from '../events/events.service';

/** Providers sending heartbeats every ~30s stay `online` inside this window. */
const ONLINE_TTL_MS = 90_000;
/** Stale entries older than 24h are garbage-collected from memory. */
const RETENTION_MS = 24 * 3600_000;

export interface ProviderHeartbeatInput {
  id: string;
  kind: ProviderKind;
  name: string;
  resolutions?: string[];
  sameDay?: boolean;
  status?: ProviderHealthStatus;
  statusDetail?: string | null;
}

export interface ProviderDemandEvent {
  kind: 'connected' | 'ping' | 'market-data.requested' | 'provider.config.updated';
  ts: string;
  contracts?: string[];
  providerId?: string;
  configVersion?: string;
  manifestVersion?: string;
}

interface StoredProvider {
  id: string;
  kind: ProviderKind;
  name: string;
  resolutions: string[];
  sameDay: boolean;
  status: ProviderHealthStatus;
  statusDetail: string | null;
  lastSeenMs: number;
}

/**
 * In-memory liveness registry and demand signal bus for external data providers.
 * Core has no compiled-in knowledge of any specific provider (`databento`, `yahoo`,
 * custom scripts, etc.); providers announce themselves via `POST /api/ingest/providers/heartbeat`
 * and listen to `GET /api/ingest/stream` for instant demand notifications.
 */
@Injectable()
export class ProviderRegistryService {
  private readonly providers = new Map<string, StoredProvider>();
  private readonly demand$ = new Subject<ProviderDemandEvent>();

  constructor(private readonly events: EventsService) {}

  get demandStream(): Observable<ProviderDemandEvent> {
    return this.demand$.asObservable();
  }

  /** Broadcast to connected market-data providers that pending/refresh requests exist. */
  notifyDemand(contracts: string[] = []): void {
    this.demand$.next({
      kind: 'market-data.requested',
      ts: new Date().toISOString(),
      contracts: [...new Set(contracts)],
    });
  }

  /** Broadcast to connected providers & supervisor that DB provider config changed. */
  notifyConfigUpdated(providerId: string, configVersion: string, manifestVersion: string): void {
    this.demand$.next({
      kind: 'provider.config.updated',
      ts: new Date().toISOString(),
      providerId,
      configVersion,
      manifestVersion,
    });
    this.events.emit({ kind: 'providers.updated' });
  }

  /** Record a heartbeat from an authenticated external provider. */
  heartbeat(
    input: ProviderHeartbeatInput,
    nowMs = Date.now(),
    configVersion?: string,
  ): ConnectedProviderDto {
    this.evictExpired(nowMs);
    const key = `${input.kind}:${input.id}`;
    const prev = this.providers.get(key);
    const wasOnline = prev ? nowMs - prev.lastSeenMs <= ONLINE_TTL_MS : false;

    const next: StoredProvider = {
      id: input.id,
      kind: input.kind,
      name: input.name,
      resolutions: input.resolutions ?? [],
      sameDay: Boolean(input.sameDay),
      status: input.status ?? 'healthy',
      statusDetail: input.statusDetail ?? null,
      lastSeenMs: nowMs,
    };
    this.providers.set(key, next);

    const changed =
      !prev ||
      !wasOnline ||
      prev.status !== next.status ||
      prev.statusDetail !== next.statusDetail ||
      prev.name !== next.name;
    if (changed) {
      this.events.emit({ kind: 'providers.updated' });
    }

    return this.toDto(next, nowMs, configVersion);
  }

  /** List known providers (both currently online and recently seen offline) for Settings → Data. */
  list(nowMs = Date.now()): ConnectedProviderDto[] {
    this.evictExpired(nowMs);
    return [...this.providers.values()]
      .map((p) => this.toDto(p, nowMs))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  }

  private toDto(p: StoredProvider, nowMs: number, configVersion?: string): ConnectedProviderDto {
    return {
      id: p.id,
      kind: p.kind,
      name: p.name,
      resolutions: p.resolutions,
      sameDay: p.sameDay,
      status: p.status,
      statusDetail: p.statusDetail,
      lastSeenAt: new Date(p.lastSeenMs).toISOString(),
      online: nowMs - p.lastSeenMs <= ONLINE_TTL_MS,
      ...(configVersion ? { configVersion } : {}),
    };
  }

  private evictExpired(nowMs: number): void {
    for (const [key, p] of this.providers) {
      if (nowMs - p.lastSeenMs > RETENTION_MS) {
        this.providers.delete(key);
      }
    }
  }
}
