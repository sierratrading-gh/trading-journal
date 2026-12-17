import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsNumber, IsOptional, IsString, Min, ValidateNested } from 'class-validator';
import type { CommissionProfileDto } from '@trading-journal/shared';
import { CommissionsService } from './commissions.service';

class CreateProfileBody {
  @IsString() name!: string;
}

class UpdateProfileBody {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class RateBody {
  @IsString() symbolRoot!: string;
  @IsNumber() @Min(0) commission!: number;
  @IsNumber() @Min(0) fee!: number;
}

class SetRatesBody {
  @IsArray() @ValidateNested({ each: true }) @Type(() => RateBody) rates!: RateBody[];
}

class AssignBody {
  // null clears the assignment (account → gross-only). IsOptional permits null.
  @IsOptional() @IsString() profileId?: string | null;
}

@Controller('commissions')
export class CommissionsController {
  constructor(private readonly commissions: CommissionsService) {}

  @Get('profiles')
  listProfiles(): Promise<CommissionProfileDto[]> {
    return this.commissions.listProfiles();
  }

  @Post('profiles')
  createProfile(@Body() body: CreateProfileBody): Promise<CommissionProfileDto> {
    return this.commissions.createProfile(body);
  }

  @Patch('profiles/:id')
  updateProfile(@Param('id') id: string, @Body() body: UpdateProfileBody): Promise<CommissionProfileDto> {
    return this.commissions.updateProfile(id, body);
  }

  @Delete('profiles/:id')
  async deleteProfile(@Param('id') id: string): Promise<{ ok: true }> {
    await this.commissions.deleteProfile(id);
    return { ok: true };
  }

  @Put('profiles/:id/rates')
  setRates(@Param('id') id: string, @Body() body: SetRatesBody): Promise<CommissionProfileDto> {
    return this.commissions.setRates(id, body);
  }

  @Put('accounts/:accountId')
  async assignAccount(@Param('accountId') accountId: string, @Body() body: AssignBody): Promise<{ ok: true }> {
    await this.commissions.assignAccount(accountId, { profileId: body.profileId ?? null });
    return { ok: true };
  }
}
