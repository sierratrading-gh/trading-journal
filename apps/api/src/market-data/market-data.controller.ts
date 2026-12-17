import { Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import {
  appMessage,
  type ConnectedProviderDto,
  type MarketDataCoverageDto,
  type MarketDataFileSort,
  type MarketDataFilesPage,
  type TranslatableMessage,
} from '@trading-journal/shared';
import { MarketDataService } from './market-data.service';
import { ProviderRegistryService } from './provider-registry.service';

class MarketDataFilesQueryDto {
  @IsOptional() @IsString() page?: string;
  @IsOptional() @IsString() pageSize?: string;
  @IsOptional() @IsString() sortBy?: string;
  @IsOptional() @IsIn(['asc', 'desc']) sortDir?: 'asc' | 'desc';
}

@Controller('market-data')
export class MarketDataController {
  constructor(
    private readonly marketData: MarketDataService,
    private readonly providers: ProviderRegistryService,
  ) {}

  /** Live presence & health of connected external market-data and trade-activity providers. */
  @Get('providers')
  listProviders(): ConnectedProviderDto[] {
    return this.providers.list();
  }

  @Get('files')
  list(@Query() query: MarketDataFilesQueryDto): Promise<MarketDataFilesPage> {
    return this.marketData.listFiles({
      page: query.page !== undefined ? Number(query.page) : undefined,
      pageSize: query.pageSize !== undefined ? Number(query.pageSize) : undefined,
      sortBy: query.sortBy as MarketDataFileSort | undefined,
      sortDir: query.sortDir,
    });
  }

  /** Coverage summary for Settings → Data (trades with no chart bars + pending/provisional counts). */
  @Get('files/coverage')
  coverage(): Promise<MarketDataCoverageDto> {
    return this.marketData.coverage();
  }

  @Post('files/refetch')
  async refetchAll(): Promise<{ message: TranslatableMessage }> {
    const { days } = await this.marketData.refetchAll();
    return { message: appMessage('marketData.fetching', { contractsDays: days }) };
  }

  /** Re-queue only contract-days that currently have trades without ready chart data. */
  @Post('files/sync-missing')
  async syncMissing(): Promise<{ message: TranslatableMessage }> {
    const { days } = await this.marketData.syncMissing();
    return { message: appMessage('marketData.synced', { days }) };
  }

  @Post('files/:id/refetch')
  async refetch(@Param('id') id: string): Promise<{ message: TranslatableMessage }> {
    await this.marketData.refetchFile(id);
    return { message: appMessage('marketData.fetching', { contractsDays: 1 }) };
  }

  @Delete('files')
  async removeAll(): Promise<{ message: TranslatableMessage }> {
    const { filesRemoved } = await this.marketData.deleteAllFiles();
    return { message: appMessage('delete.marketData.allDone', { filesRemoved }) };
  }

  @Delete('files/:id')
  async remove(@Param('id') id: string): Promise<{ message: TranslatableMessage }> {
    const { contractSymbol, tradingDate } = await this.marketData.deleteFile(id);
    return { message: appMessage('delete.marketData.done', { contractSymbol, tradingDate }) };
  }
}
