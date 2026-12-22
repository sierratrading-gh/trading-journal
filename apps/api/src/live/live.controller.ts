import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  ASSET_CLASSES,
  INGEST_FILL_MODES,
  type AssetClass,
  type IngestFillMode,
  type Side,
} from '@trading-journal/shared';
import { ApiKeyGuard } from '../common/api-key.guard';
import type { NormalizedFill } from '../common/fills';
import { LiveIngestService, type IngestResult } from './live-ingest.service';

export class FillBody implements NormalizedFill {
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsString() @MaxLength(128) accountIdentifier!: string;
  @IsString() @MaxLength(64) contractSymbol!: string;
  @IsIn(['buy', 'sell']) side!: Side;
  @IsNumber() @IsPositive() qty!: number;
  @IsNumber() price!: number;
  @IsISO8601() execTimeUtc!: string;
  @IsOptional() @IsString() @MaxLength(128) orderId?: string;
  @IsOptional() @IsString() @MaxLength(128) fillId?: string;
  @IsOptional() @IsString() @MaxLength(128) externalId?: string;
  @IsOptional() @IsIn([...ASSET_CLASSES]) assetClass?: AssetClass;
  @IsOptional() @IsNumber() seq?: number;
}

export class IngestFillsBody {
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsOptional() @IsIn([...INGEST_FILL_MODES]) mode?: IngestFillMode;
  @IsArray()
  @ArrayMaxSize(20000)
  @ValidateNested({ each: true })
  @Type(() => FillBody)
  fills!: FillBody[];
}

/**
 * Legacy `/api/live/fills` alias retained for backwards compatibility with existing
 * callers; new trade-activity providers should target `/api/ingest/fills`.
 */
@Controller('live')
export class LiveController {
  constructor(private readonly ingest: LiveIngestService) {}

  @Post('fills')
  @UseGuards(ApiKeyGuard)
  postFills(@Body() body: IngestFillsBody): Promise<IngestResult> {
    return this.ingest.ingestFills(body.source ?? 'api', body.fills, { mode: body.mode });
  }
}
