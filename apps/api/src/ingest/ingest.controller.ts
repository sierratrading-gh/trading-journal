import { Body, Controller, Get, NotFoundException, Param, Post, Query, Sse, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { interval, map, merge, of, type Observable } from 'rxjs';
import {
  BUILTIN_PROVIDER_IDS,
  PROVIDER_HEALTH_STATUSES,
  PROVIDER_KINDS,
  RESOLUTIONS,
  type BuiltinProviderId,
  type ConnectedProviderDto,
  type IngestBarsResultDto,
  type IngestBrokerConnectionDto,
  type MarketDataRequestDto,
  type ProviderHealthStatus,
  type ProviderKind,
  type ProviderManifestDto,
  type ProviderRemoteConfigDto,
  type Resolution,
  type Side,
  type UpdateBrokerConnectionStateDto,
} from '@trading-journal/shared';
import { AppConfigService } from '../config/app-config.service';
import { ApiKeyGuard } from '../common/api-key.guard';
import type { NormalizedOrderEvent, OrderEventStatus } from '../common/orders';
import { MarketDataService } from '../market-data/market-data.service';
import { ProviderRegistryService, type ProviderDemandEvent } from '../market-data/provider-registry.service';
import { IngestFillsBody } from '../live/live.controller';
import { LiveIngestService, type IngestResult } from '../live/live-ingest.service';
import { BrokersService } from '../brokers/brokers.service';
import { IngestService } from './ingest.service';

const ORDER_EVENT_STATUSES: readonly OrderEventStatus[] = [
  'submitted',
  'accepted',
  'modified',
  'replaced',
  'canceled',
  'partial_fill',
  'filled',
  'held',
  'rejected',
  'other',
];

class ProviderHeartbeatBody {
  @IsString() @IsNotEmpty() @MaxLength(64) id!: string;
  @IsIn([...PROVIDER_KINDS]) kind!: ProviderKind;
  @IsString() @IsNotEmpty() @MaxLength(128) name!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) resolutions?: string[];
  @IsOptional() @IsBoolean() sameDay?: boolean;
  @IsOptional() @IsIn([...PROVIDER_HEALTH_STATUSES]) status?: ProviderHealthStatus;
  @IsOptional() @IsString() @MaxLength(500) statusDetail?: string | null;
}

class MarketDataRequestsQueryDto {
  @IsOptional() @IsIn(['true', 'false', '1', '0']) includeUpgrades?: string;
  @IsOptional() @IsIn(['true', 'false', '1', '0']) sameDay?: string;
  @IsOptional() @IsString() limit?: string;
}

class BarItemBody {
  @IsInt() @IsPositive() ts!: number;
  @IsNumber() open!: number;
  @IsNumber() high!: number;
  @IsNumber() low!: number;
  @IsNumber() close!: number;
  @IsInt() @Min(0) volume!: number;
}

class IngestBarsBody {
  @IsString() @IsNotEmpty() @MaxLength(32) contractSymbol!: string;
  @IsString() @IsNotEmpty() @MaxLength(10) tradingDate!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) provider!: string;
  @IsOptional() @IsString() @MaxLength(64) dataset?: string;
  @IsOptional() @IsIn([...RESOLUTIONS]) resolution?: Resolution;
  @IsOptional() @IsBoolean() provisional?: boolean;
  @IsOptional() @IsIn(['ready', 'gap', 'failed']) status?: 'ready' | 'gap' | 'failed';
  @IsOptional() @IsString() @MaxLength(500) error?: string | null;
  @IsOptional() @IsBoolean() force?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100000)
  @ValidateNested({ each: true })
  @Type(() => BarItemBody)
  bars?: BarItemBody[];
}

class OrderEventBody implements NormalizedOrderEvent {
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsString() @IsNotEmpty() @MaxLength(128) accountIdentifier!: string;
  @IsString() @IsNotEmpty() @MaxLength(64) contractSymbol!: string;
  @IsOptional() @IsString() @MaxLength(128) internalOrderId?: string;
  @IsOptional() @IsString() @MaxLength(128) serviceOrderId?: string;
  @IsOptional() @IsString() @MaxLength(128) clientOrderId?: string;
  @IsOptional() @IsString() @MaxLength(128) linkedServiceOrderId?: string;
  @IsOptional() @IsString() @MaxLength(128) fillExecutionId?: string;
  @IsOptional() @IsString() @MaxLength(64) orderType?: string;
  @IsOptional() @IsIn(['buy', 'sell']) side?: Side;
  @IsOptional() @IsNumber() @IsPositive() qty?: number;
  @IsOptional() @IsNumber() @Min(0) filledQty?: number;
  @IsOptional() @IsNumber() price?: number;
  @IsOptional() @IsNumber() price2?: number;
  @IsOptional() @IsNumber() fillPrice?: number;
  @IsOptional() @IsInt() statusCode?: number;
  @IsIn([...ORDER_EVENT_STATUSES]) status!: OrderEventStatus;
  @IsString() @IsNotEmpty() @MaxLength(256) action!: string;
  @IsOptional() @IsString() @MaxLength(256) note?: string;
  @IsOptional() @IsNumber() positionQty?: number;
  @IsISO8601() eventTimeUtc!: string;
  @IsOptional() @IsISO8601() transTimeUtc?: string;
  @IsOptional() @IsInt() seq?: number;
  @IsOptional() @IsObject() rawTags?: Record<string, string>;
}

class IngestOrderEventsBody {
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsArray()
  @ArrayMaxSize(20000)
  @ValidateNested({ each: true })
  @Type(() => OrderEventBody)
  events!: OrderEventBody[];
}

function parseBoolParam(raw?: string): boolean | undefined {
  if (raw === undefined) return undefined;
  return raw === 'true' || raw === '1';
}

/**
 * Authenticated ingestion & demand-coordination gateway for external data providers.
 * All routes require `x-api-key` (or `Authorization: Bearer <INGEST_API_KEY>`) and
 * reject browser cross-origin traffic.
 */
@Controller('ingest')
@UseGuards(ApiKeyGuard)
export class IngestController {
  constructor(
    private readonly ingest: IngestService,
    private readonly marketData: MarketDataService,
    private readonly providers: ProviderRegistryService,
    private readonly liveIngest: LiveIngestService,
    private readonly config: AppConfigService,
    private readonly brokers: BrokersService,
  ) {}

  /** Register or refresh an external provider's health & capabilities. */
  @Post('providers/heartbeat')
  heartbeat(@Body() body: ProviderHeartbeatBody): ConnectedProviderDto {
    return this.providers.heartbeat(
      body,
      Date.now(),
      this.config.getProviderConfigVersion(body.id),
    );
  }

  /** Supervisor manifest: which built-in providers are enabled and their config versions. */
  @Get('providers/manifest')
  providerManifest(): ProviderManifestDto {
    return this.config.getProviderManifest();
  }

  /** Provider-scoped DB config + decrypted secrets (only accessible via ApiKeyGuard). */
  @Get('providers/:id/config')
  providerConfig(@Param('id') id: string): ProviderRemoteConfigDto {
    if (!(BUILTIN_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new NotFoundException(`unknown built-in provider: ${id}`);
    }
    return this.config.getProviderRemoteConfig(id as BuiltinProviderId);
  }

  /**
   * Real-time Server-Sent Events stream for market-data providers: emits an immediate
   * `connected` frame, 25s keep-alive `ping` frames, and `market-data.requested` frames
   * whenever imports, live closes, or user re-syncs queue new market-data demand.
   */
  @Sse('stream')
  stream(): Observable<{ data: ProviderDemandEvent }> {
    const initial$ = of<ProviderDemandEvent>({ kind: 'connected', ts: new Date().toISOString() });
    const keepalive$ = interval(25_000).pipe(
      map((): ProviderDemandEvent => ({ kind: 'ping', ts: new Date().toISOString() })),
    );
    return merge(initial$, keepalive$, this.providers.demandStream).pipe(
      map((event) => ({ data: event })),
    );
  }

  /** List open `(contractSymbol, tradingDate)` market-data requests with precomputed UTC bounds. */
  @Get('market-data/requests')
  listRequests(@Query() query: MarketDataRequestsQueryDto): Promise<MarketDataRequestDto[]> {
    return this.marketData.listRequests({
      includeUpgrades: parseBoolParam(query.includeUpgrades),
      sameDay: parseBoolParam(query.sameDay),
      limit: query.limit !== undefined ? Number(query.limit) : undefined,
    });
  }

  /** Submit OHLCV bars (or a `gap`/`failed` report) for one `(contractSymbol, tradingDate)`. */
  @Post('bars')
  postBars(@Body() body: IngestBarsBody): Promise<IngestBarsResultDto> {
    return this.ingest.ingestBars(body);
  }

  /** Push real-time (`mode: 'live'`) or historical (`mode: 'backfill'`) executions. */
  @Post('fills')
  postFills(@Body() body: IngestFillsBody): Promise<IngestResult> {
    return this.liveIngest.ingestFills(body.source ?? 'provider', body.fills, { mode: body.mode });
  }

  /** Push normalized order-lifecycle events (for R-multiples, brackets, and stop-adherence). */
  @Post('order-events')
  postOrderEvents(
    @Body() body: IngestOrderEventsBody,
  ): Promise<{ received: number; inserted: number; duplicatesSkipped: number; paused?: boolean }> {
    return this.liveIngest.ingestOrderEvents(body.source ?? 'provider', body.events);
  }

  /** Return enabled broker connections with decrypted credentials for the `broker-sync` provider. */
  @Get('broker-connections')
  listBrokerConnections(): Promise<IngestBrokerConnectionDto[]> {
    return this.brokers.listEnabledForIngest();
  }

  /** Persist cursor, health status, and rotated tokens reported by `broker-sync`. */
  @Post('broker-connections/:id/state')
  async updateBrokerConnectionState(
    @Param('id') id: string,
    @Body() body: UpdateBrokerConnectionStateDto,
  ): Promise<{ ok: true }> {
    await this.brokers.updateStateFromIngest(id, body);
    return { ok: true };
  }
}
