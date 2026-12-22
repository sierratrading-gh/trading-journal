import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min } from 'class-validator';
import {
  COCKPIT_ALERT_TYPES,
  GOAL_OUTCOMES,
  SESSION_GRADES,
  type CockpitAlertType,
  type CockpitSessionDto,
  type DayPlanDto,
  type EnforcementConfigDto,
  type ExceptionNoteDto,
  type GoalOutcome,
  type IfThenPlanDto,
  type ManualCooldownDto,
  type SessionGrade,
  type SessionReviewDto,
  type TagDto,
  type WeeklyReviewDto,
} from '@trading-journal/shared';
import { CockpitService } from './cockpit.service';
import { WeeklyReviewService } from './weekly-review.service';
import { IfThenService } from './if-then.service';
import { ExceptionService } from './exception.service';

class UpsertDayPlanBody {
  @IsOptional() @IsString() bias?: string | null;
  @IsOptional() @IsInt() @Min(0) maxTrades?: number | null;
  @IsOptional() @IsString() focusNotes?: string | null;
  @IsOptional() @IsString() intention?: string | null;
  @IsOptional() @IsString() premortem?: string | null;
}

class UpsertSessionReviewBody {
  @IsOptional() @IsString() reflection?: string | null;
  @IsOptional() @IsString() wentWell?: string | null;
  @IsOptional() @IsString() toImprove?: string | null;
  @IsOptional() @IsString() followedPlan?: string | null;
  @IsOptional() @IsIn([...SESSION_GRADES]) grade?: SessionGrade | null;
  @IsOptional() @IsIn([...GOAL_OUTCOMES]) goalMet?: GoalOutcome | null;
  @IsOptional() @IsString() goalNote?: string | null;
  @IsOptional() @IsIn([...GOAL_OUTCOMES]) premortemHit?: GoalOutcome | null;
  @IsOptional() @IsString() carryForward?: string | null;
  @IsOptional() @IsString() bestTradeId?: string | null;
  @IsOptional() @IsString() worstTradeId?: string | null;
  @IsOptional() @IsString() worstTradeNote?: string | null;
}

class SetBestTradeBody {
  @IsBoolean() best!: boolean;
}

class CreateIfThenBody {
  @IsIn([...COCKPIT_ALERT_TYPES]) trigger!: CockpitAlertType;
  @IsString() @IsNotEmpty() response!: string;
}

class UpdateIfThenBody {
  @IsOptional() @IsIn([...COCKPIT_ALERT_TYPES]) trigger?: CockpitAlertType;
  @IsOptional() @IsString() response?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

class SaveExceptionBody {
  @IsString() @IsNotEmpty() tradingDate!: string;
  @IsIn([...COCKPIT_ALERT_TYPES]) patternType!: CockpitAlertType;
  @IsString() prompt!: string;
  @IsString() @IsNotEmpty() answer!: string;
}

class SetSessionTagsBody {
  @IsArray() @IsString({ each: true }) tagIds!: string[];
}

class StartCooldownBody {
  @IsInt() @Min(1) @Max(86400) seconds!: number;
}

class SetReviewedBody {
  @IsBoolean() reviewed!: boolean;
}

class AcknowledgeAlertsBatchBody {
  @IsArray() @IsString({ each: true }) ids!: string[];
}

class UpsertWeeklyReviewBody {
  @IsOptional() @IsString() focus?: string | null;
  @IsOptional() @IsIn([...GOAL_OUTCOMES]) focusGrade?: GoalOutcome | null;
  @IsOptional() @IsString() notes?: string | null;
}

@Controller('cockpit')
export class CockpitController {
  constructor(
    private readonly cockpit: CockpitService,
    private readonly weekly: WeeklyReviewService,
    private readonly ifThen: IfThenService,
    private readonly exceptions: ExceptionService,
  ) {}

  /** The live (or a past) session payload. `date` = a session start date (YYYY-MM-DD). */
  @Get('session')
  session(@Query('date') date?: string): Promise<CockpitSessionDto> {
    return this.cockpit.session(date || undefined);
  }

  /** Create/update the day plan for one session date. */
  @Put('plan/:date')
  upsertPlan(@Param('date') date: string, @Body() body: UpsertDayPlanBody): Promise<DayPlanDto> {
    return this.cockpit.upsertPlan(date, body);
  }

  /** Config feed for the SierraChart ACSIL enforcer study (polled ~1/min). */
  @Get('enforcement/config')
  enforcementConfig(): Promise<EnforcementConfigDto> {
    return this.cockpit.enforcementConfig();
  }

  /** Start (or replace) the manual cooldown timer. */
  @Put('cooldown')
  startCooldown(@Body() body: StartCooldownBody): Promise<ManualCooldownDto> {
    return this.cockpit.startCooldown(body.seconds);
  }

  /** Stop the manual cooldown timer. */
  @Delete('cooldown')
  async stopCooldown(): Promise<{ ok: true }> {
    await this.cockpit.stopCooldown();
    return { ok: true };
  }

  /** Create/update the end-of-day session review for one session date (partial). */
  @Put('review/:date')
  upsertReview(
    @Param('date') date: string,
    @Body() body: UpsertSessionReviewBody,
  ): Promise<SessionReviewDto> {
    return this.cockpit.upsertReview(date, body);
  }

  /** Close the session — the deliberate end-of-day sign-off. */
  @Post('review/:date/close')
  closeReview(@Param('date') date: string): Promise<SessionReviewDto> {
    return this.cockpit.setReviewClosed(date, true);
  }

  /** Reopen a closed session for further edits. */
  @Post('review/:date/reopen')
  reopenReview(@Param('date') date: string): Promise<SessionReviewDto> {
    return this.cockpit.setReviewClosed(date, false);
  }

  /** Replace the session day's label-tag set (session-type tags only). */
  @Put('review/:date/tags')
  setSessionTags(@Param('date') date: string, @Body() body: SetSessionTagsBody): Promise<TagDto[]> {
    return this.cockpit.setSessionTags(date, body.tagIds);
  }

  /** Mark a trade reviewed (or clear it) from the live feed. */
  @Put('trades/:id/reviewed')
  async setReviewed(@Param('id') id: string, @Body() body: SetReviewedBody): Promise<{ ok: true }> {
    await this.cockpit.setReviewed(id, body.reviewed);
    return { ok: true };
  }

  /** Toggle a trade as its session day's best trade (SMB ritual). */
  @Put('trades/:id/best-of-day')
  setBestOfDay(@Param('id') id: string, @Body() body: SetBestTradeBody): Promise<{ bestOfDay: boolean }> {
    return this.cockpit.setBestTradeOfDay(id, body.best);
  }

  /** Batch-acknowledge a group of tilt alerts in one request. */
  @Put('alerts/ack')
  async acknowledgeAlerts(@Body() body: AcknowledgeAlertsBatchBody): Promise<{ ok: true }> {
    await this.cockpit.acknowledgeAlerts(body.ids);
    return { ok: true };
  }

  /** Acknowledge (dismiss) a tilt alert so it leaves the active banner. */
  @Put('alerts/:id/ack')
  async acknowledgeAlert(@Param('id') id: string): Promise<{ ok: true }> {
    await this.cockpit.acknowledgeAlert(id);
    return { ok: true };
  }

  /** The weekly review for the week containing `week` (any date in it); omitted ⇒ current week. */
  @Get('weekly')
  getWeekly(@Query('week') week?: string): Promise<WeeklyReviewDto> {
    return this.weekly.review(week || undefined);
  }

  /** Create/update the stored weekly fields (focus / focusGrade / notes) — partial. */
  @Put('weekly/:week')
  upsertWeekly(@Param('week') week: string, @Body() body: UpsertWeeklyReviewBody): Promise<WeeklyReviewDto> {
    return this.weekly.upsert(week, body);
  }

  /** Close the week — the deliberate weekly sign-off. */
  @Post('weekly/:week/close')
  closeWeekly(@Param('week') week: string): Promise<WeeklyReviewDto> {
    return this.weekly.setClosed(week, true);
  }

  /** Reopen a closed week for further edits. */
  @Post('weekly/:week/reopen')
  reopenWeekly(@Param('week') week: string): Promise<WeeklyReviewDto> {
    return this.weekly.setClosed(week, false);
  }

  /** The trader's implementation intentions (standing {trigger → response} rules). */
  @Get('ifthen')
  listIfThen(): Promise<IfThenPlanDto[]> {
    return this.ifThen.list();
  }

  /** Add an implementation intention. */
  @Post('ifthen')
  createIfThen(@Body() body: CreateIfThenBody): Promise<IfThenPlanDto> {
    return this.ifThen.create(body);
  }

  /** Update an implementation intention (trigger/response/active). */
  @Patch('ifthen/:id')
  updateIfThen(@Param('id') id: string, @Body() body: UpdateIfThenBody): Promise<IfThenPlanDto> {
    return this.ifThen.update(id, body);
  }

  /** Delete an implementation intention. */
  @Delete('ifthen/:id')
  async deleteIfThen(@Param('id') id: string): Promise<{ ok: true }> {
    await this.ifThen.remove(id);
    return { ok: true };
  }

  /** Record what the trader did instead when a frequent tilt pattern didn't fire. */
  @Post('exception')
  saveException(@Body() body: SaveExceptionBody): Promise<ExceptionNoteDto> {
    return this.exceptions.save(body);
  }

  /** The accumulated best-practices checklist (shown in pre-flight). */
  @Get('best-practices')
  bestPractices(): Promise<ExceptionNoteDto[]> {
    return this.exceptions.bestPractices();
  }
}
