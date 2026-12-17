import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { IsInt, IsNumber, IsOptional, IsPositive, IsString, Min } from 'class-validator';
import type { InstrumentDto } from '@trading-journal/shared';
import { InstrumentsService } from './instruments.service';

class CreateInstrumentBody {
  @IsString() symbolRoot!: string;
  @IsNumber() @IsPositive() pointValue!: number;
  @IsNumber() @IsPositive() tickSize!: number;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() @IsString() databentoDataset?: string;
  // @IsOptional() also permits null (→ falls back to the global scratch band).
  @IsOptional() @IsInt() @Min(0) scratchTicks?: number | null;
  // Estimated-R denominator; null ⇒ derive it from this symbol's stop-attributed trades.
  // @Min(1): a zero reference would make every estimate divide by nothing.
  @IsOptional() @IsInt() @Min(1) referenceRiskTicks?: number | null;
  // @IsOptional() also permits null (→ clears the description).
  @IsOptional() @IsString() description?: string | null;
}

class UpdateInstrumentBody {
  @IsOptional() @IsNumber() @IsPositive() pointValue?: number;
  @IsOptional() @IsNumber() @IsPositive() tickSize?: number;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() @IsString() databentoDataset?: string;
  @IsOptional() @IsInt() @Min(0) scratchTicks?: number | null;
  @IsOptional() @IsInt() @Min(1) referenceRiskTicks?: number | null;
  @IsOptional() @IsString() description?: string | null;
}

@Controller('instruments')
export class InstrumentsController {
  constructor(private readonly instruments: InstrumentsService) {}

  @Get()
  list(): Promise<InstrumentDto[]> {
    return this.instruments.list();
  }

  /** Only instruments present in the trade data (for the Trades-page symbol filter). */
  @Get('used')
  listUsed(): Promise<InstrumentDto[]> {
    return this.instruments.listUsed();
  }

  @Post()
  create(@Body() body: CreateInstrumentBody): Promise<InstrumentDto> {
    return this.instruments.create(body);
  }

  @Patch(':root')
  update(@Param('root') root: string, @Body() body: UpdateInstrumentBody): Promise<InstrumentDto> {
    return this.instruments.update(root, body);
  }

  @Delete(':root')
  async remove(@Param('root') root: string): Promise<{ ok: true }> {
    await this.instruments.remove(root);
    return { ok: true };
  }
}
