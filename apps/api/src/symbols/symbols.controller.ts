import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { IsNotEmpty, IsString } from 'class-validator';
import {
  appMessage,
  type SymbolAliasDto,
  type SymbolGroupsDto,
  type TranslatableMessage,
} from '@trading-journal/shared';
import { SymbolsService } from './symbols.service';

class RemapBody {
  @IsString() @IsNotEmpty() canonicalSymbol!: string;
}

@Controller('symbols')
export class SymbolsController {
  constructor(private readonly symbols: SymbolsService) {}

  @Get()
  list(): Promise<SymbolGroupsDto> {
    return this.symbols.listGroups();
  }

  @Patch(':rawSymbol')
  async remap(
    @Param('rawSymbol') rawSymbol: string,
    @Body() body: RemapBody,
  ): Promise<{ message: TranslatableMessage; alias: SymbolAliasDto }> {
    const alias = await this.symbols.remap(decodeURIComponent(rawSymbol), body.canonicalSymbol);
    return {
      message: appMessage('symbol.remapped', {
        rawSymbol: alias.rawSymbol,
        canonicalSymbol: alias.canonicalSymbol,
      }),
      alias,
    };
  }
}
