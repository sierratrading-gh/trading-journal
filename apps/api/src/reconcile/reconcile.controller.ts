import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { IsArray, IsIn, IsNumber, IsOptional, IsString } from 'class-validator';
import type {
  ReconcileDiagnosisDto,
  ReconcilePurgePreviewDto,
  ReconcileRequest,
  TradeListItemDto,
  TranslatableMessage,
} from '@trading-journal/shared';
import { ReconcileService } from './reconcile.service';
import { AppException } from '../common/app-error';

/** One body shape for both actions; the service validates the per-action fields. */
class ReconcileBody {
  @IsIn(['rekey', 'manualClose']) action!: 'rekey' | 'manualClose';
  @IsOptional() @IsArray() @IsString({ each: true }) executionIds?: string[];
  @IsOptional() @IsNumber() exitPrice?: number;
  @IsOptional() @IsString() exitTimeUtc?: string;
}

class PurgeBody {
  @IsString() accountId!: string;
  @IsString() fromUtc!: string;
}

@Controller('reconcile')
export class ReconcileController {
  constructor(private readonly reconcile: ReconcileService) {}

  /** Every open position — the reconciliation worklist. */
  @Get('open')
  listOpen(): Promise<TradeListItemDto[]> {
    return this.reconcile.listOpen();
  }

  /** Blast-radius preview for a purge (read-only). Declared before `:tradeId`. */
  @Get('purge-preview')
  purgePreview(
    @Query('accountId') accountId: string,
    @Query('fromUtc') fromUtc: string,
  ): Promise<ReconcilePurgePreviewDto> {
    if (!accountId || !fromUtc) throw AppException.of('error.validation', { field: 'accountId' }, 400);
    return this.reconcile.purgePreview(accountId, fromUtc);
  }

  /** Permanently delete executions on/after a cutoff, then recompute. Before `:tradeId`. */
  @Post('purge')
  purge(@Body() body: PurgeBody): Promise<{ message: TranslatableMessage }> {
    return this.reconcile.purge(body.accountId, body.fromUtc).then((message) => ({ message }));
  }

  /** Diagnose a stuck-open trade for symbol-drift candidates. */
  @Get(':tradeId')
  diagnose(@Param('tradeId') tradeId: string): Promise<ReconcileDiagnosisDto> {
    return this.reconcile.diagnose(tradeId);
  }

  /** Resolve a stuck-open trade by re-keying drifted fills or injecting a synthetic close. */
  @Post(':tradeId')
  resolve(
    @Param('tradeId') tradeId: string,
    @Body() body: ReconcileBody,
  ): Promise<{ message: TranslatableMessage }> {
    const req = toRequest(body);
    return this.reconcile.resolve(tradeId, req).then((message) => ({ message }));
  }
}

/** Narrow the loose body to the discriminated request the service expects. */
function toRequest(body: ReconcileBody): ReconcileRequest {
  if (body.action === 'rekey') {
    if (!body.executionIds?.length) throw AppException.of('error.reconcile.invalidExecutions', {}, 400);
    return { action: 'rekey', executionIds: body.executionIds };
  }
  if (typeof body.exitPrice !== 'number') {
    throw AppException.of('error.validation', { field: 'exitPrice' }, 400);
  }
  return { action: 'manualClose', exitPrice: body.exitPrice, exitTimeUtc: body.exitTimeUtc };
}
