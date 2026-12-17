import { Body, Controller, Delete, Get, Param, Patch } from '@nestjs/common';
import { IsBoolean, IsInt, IsNumber, IsOptional, Min } from 'class-validator';
import { appMessage, type AccountDto, type TranslatableMessage } from '@trading-journal/shared';
import { AccountsService } from './accounts.service';

class UpdateAccountCockpitBody {
  // null clears the per-account override (falls back to the global default).
  @IsOptional() @IsNumber() @Min(0) dailyMaxLossUsd?: number | null;
  @IsOptional() @IsNumber() @Min(0) maxOpenPositionRiskUsd?: number | null;
  // Whole-contract cap ≥ 1 (null clears the override).
  @IsOptional() @IsInt() @Min(1) maxContracts?: number | null;
  @IsOptional() @IsBoolean() cockpitAlertsMuted?: boolean;
}

@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  list(): Promise<AccountDto[]> {
    return this.accounts.list();
  }

  @Patch(':id/cockpit')
  async updateCockpit(
    @Param('id') id: string,
    @Body() body: UpdateAccountCockpitBody,
  ): Promise<AccountDto[]> {
    await this.accounts.updateCockpit(id, body);
    return this.accounts.list();
  }

  // Static route declared before the parameterized one so `/accounts/data` can
  // never be captured as `:id/data`.
  @Delete('data')
  async removeAll(): Promise<{ message: TranslatableMessage }> {
    const { accountsRemoved, executionsRemoved, tradesRemoved } = await this.accounts.removeAllData();
    return { message: appMessage('delete.account.allDone', { accountsRemoved, executionsRemoved, tradesRemoved }) };
  }

  @Delete(':id/data')
  async removeData(@Param('id') id: string): Promise<{ message: TranslatableMessage }> {
    const { account, executionsRemoved, tradesRemoved } = await this.accounts.removeData(id);
    return { message: appMessage('delete.account.done', { account, executionsRemoved, tradesRemoved }) };
  }
}
