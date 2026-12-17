import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  CreatePlaybookDto,
  CreatePlaybookRuleDto,
  PlaybookDto,
  PlaybookRuleDto,
  SetTradePlaybookDto,
  TradePlaybookDto,
  TwconfigSuggestionDto,
  UpdatePlaybookDto,
  UpdatePlaybookRuleDto,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';
import { deriveAutoCheck, type AutoCheckSignals } from './auto-check';

/** A playbook row with its ordered rules (the shape the mappers expect). */
type PlaybookWithRules = Prisma.PlaybookGetPayload<{ include: { rules: true } }>;

/** The per-member fields needed to derive auto-checks + cascade an assignment. */
const MEMBER_SELECT = {
  id: true,
  initialStopPrice: true,
  manualStopPrice: true,
  stopWidened: true,
  cockpitAlerts: { select: { type: true } },
} satisfies Prisma.TradeSelect;

type MemberRow = Prisma.TradeGetPayload<{ select: typeof MEMBER_SELECT }>;

function toRuleDto(rule: PlaybookWithRules['rules'][number]): PlaybookRuleDto {
  return { id: rule.id, label: rule.label, sortOrder: rule.sortOrder, autoCheckKey: rule.autoCheckKey };
}

/** Map a playbook (+ its rules) to the DTO; `tradeCount` only supplied by the manager list. */
export function toPlaybookDto(pb: PlaybookWithRules, tradeCount?: number): PlaybookDto {
  return {
    id: pb.id,
    name: pb.name,
    color: pb.color,
    description: pb.description,
    sortOrder: pb.sortOrder,
    archived: pb.archived,
    rules: [...pb.rules].sort((a, b) => a.sortOrder - b.sortOrder).map(toRuleDto),
    ...(tradeCount !== undefined ? { tradeCount } : {}),
  };
}

/**
 * Build the trade-detail playbook block from an already-loaded trade (playbook + rules +
 * this trade's rule checks). Pure — no I/O — so the trades service can call it inline.
 * Null when the trade is untagged.
 */
export function buildTradePlaybookDto(
  trade: {
    playbookId: string | null;
    playbook: PlaybookWithRules | null;
    ruleChecks: { ruleId: string; status: Prisma.TradeRuleCheckGetPayload<object>['status']; auto: boolean }[];
  },
): TradePlaybookDto | null {
  if (!trade.playbookId || !trade.playbook) return null;
  return {
    playbook: toPlaybookDto(trade.playbook),
    checks: trade.ruleChecks.map((c) => ({ ruleId: c.ruleId, status: c.status, auto: c.auto })),
  };
}

function memberSignals(m: MemberRow): AutoCheckSignals {
  return {
    hasStop: m.initialStopPrice != null || m.manualStopPrice != null,
    stopWidened: m.stopWidened,
    alertTypes: new Set(m.cockpitAlerts.map((a) => a.type)),
  };
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/** Strip the trailing ".twconfig" extension to get the bare setup label. */
function twconfigLabel(note: string): string {
  return note.replace(/\.twconfig$/i, '');
}

@Injectable()
export class PlaybooksService {
  constructor(private readonly prisma: PrismaService) {}

  /** All playbooks (rules + trade counts), ordered for display. Archived hidden by default. */
  async list(includeArchived = false): Promise<PlaybookDto[]> {
    const playbooks = await this.prisma.playbook.findMany({
      where: includeArchived ? undefined : { archived: false },
      include: { rules: { orderBy: { sortOrder: 'asc' } }, _count: { select: { trades: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return playbooks.map((p) => toPlaybookDto(p, p._count.trades));
  }

  async create(dto: CreatePlaybookDto): Promise<PlaybookDto> {
    const name = dto.name.trim();
    if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
    const max = await this.prisma.playbook.aggregate({ _max: { sortOrder: true } });
    try {
      const pb = await this.prisma.playbook.create({
        data: {
          name,
          color: dto.color ?? null,
          description: dto.description?.trim() || null,
          sortOrder: (max._max.sortOrder ?? -1) + 1,
        },
        include: { rules: true },
      });
      return toPlaybookDto(pb, 0);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.playbook.duplicate', { name }, 409);
      throw e;
    }
  }

  async update(id: string, dto: UpdatePlaybookDto): Promise<PlaybookDto> {
    await this.ensureExists(id);
    const data: Prisma.PlaybookUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim();
      if (!name) throw AppException.of('error.validation', { field: 'name' }, 422);
      data.name = name;
    }
    if (dto.color !== undefined) data.color = dto.color;
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.archived !== undefined) data.archived = dto.archived;
    try {
      const pb = await this.prisma.playbook.update({
        where: { id },
        data,
        include: { rules: { orderBy: { sortOrder: 'asc' } }, _count: { select: { trades: true } } },
      });
      return toPlaybookDto(pb, pb._count.trades);
    } catch (e) {
      if (isUniqueViolation(e)) throw AppException.of('error.playbook.duplicate', { name: dto.name?.trim() ?? '' }, 409);
      throw e;
    }
  }

  async remove(id: string): Promise<void> {
    await this.ensureExists(id);
    await this.prisma.playbook.delete({ where: { id } }); // cascades rules + trade_rule_check; SetNull on trade.playbookId
  }

  async addRule(playbookId: string, dto: CreatePlaybookRuleDto): Promise<PlaybookDto> {
    await this.ensureExists(playbookId);
    const label = dto.label.trim();
    if (!label) throw AppException.of('error.validation', { field: 'label' }, 422);
    const max = await this.prisma.playbookRule.aggregate({ where: { playbookId }, _max: { sortOrder: true } });
    await this.prisma.playbookRule.create({
      data: { playbookId, label, autoCheckKey: dto.autoCheckKey ?? null, sortOrder: (max._max.sortOrder ?? -1) + 1 },
    });
    return this.getPlaybook(playbookId);
  }

  async updateRule(playbookId: string, ruleId: string, dto: UpdatePlaybookRuleDto): Promise<PlaybookDto> {
    await this.ensureRule(playbookId, ruleId);
    const data: Prisma.PlaybookRuleUpdateInput = {};
    if (dto.label !== undefined) {
      const label = dto.label.trim();
      if (!label) throw AppException.of('error.validation', { field: 'label' }, 422);
      data.label = label;
    }
    if (dto.autoCheckKey !== undefined) data.autoCheckKey = dto.autoCheckKey;
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    await this.prisma.playbookRule.update({ where: { id: ruleId }, data });
    return this.getPlaybook(playbookId);
  }

  async removeRule(playbookId: string, ruleId: string): Promise<PlaybookDto> {
    await this.ensureRule(playbookId, ruleId);
    await this.prisma.playbookRule.delete({ where: { id: ruleId } }); // cascades trade_rule_check
    return this.getPlaybook(playbookId);
  }

  /**
   * Distinct `.twconfig` labels mined from order-event notes (taxonomy seed),
   * most-used first — offered as setup-name suggestions when creating a playbook. The bare
   * label (extension stripped) is what the trade-card suggestion later matches on.
   */
  async twconfigSuggestions(): Promise<TwconfigSuggestionDto[]> {
    const rows = await this.prisma.orderEvent.groupBy({
      by: ['note'],
      where: { note: { endsWith: '.twconfig' } },
      _count: { note: true },
      orderBy: { _count: { note: 'desc' } },
    });
    return rows
      .filter((r): r is typeof r & { note: string } => !!r.note)
      .map((r) => ({ note: r.note, count: r._count.note }));
  }

  /**
   * Assign (or clear, when `playbookId` is null) a trade's setup and record its per-rule
   * checks. Auto-keyed rules are derived per trade from computed signals ({@link deriveAutoCheck});
   * manual rules take the sent status. The assignment + checks CASCADE to every member of the
   * trade's decision — a copy-fleet decision is one logical trade, so one setup (mirrors how
   * mark-reviewed cascades). Auto-checks are re-derived per member off that member's own signals.
   */
  async setTradePlaybook(tradeId: string, dto: SetTradePlaybookDto): Promise<TradePlaybookDto | null> {
    const trade = await this.prisma.trade.findUnique({ where: { id: tradeId }, select: { id: true, decisionId: true } });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);

    let rules: PlaybookWithRules['rules'] = [];
    if (dto.playbookId) {
      const pb = await this.prisma.playbook.findUnique({ where: { id: dto.playbookId }, include: { rules: true } });
      if (!pb) throw AppException.of('error.notFound', { resource: 'playbook' }, 404);
      rules = pb.rules;
      const ruleIds = new Set(rules.map((r) => r.id));
      for (const c of dto.checks) {
        if (!ruleIds.has(c.ruleId)) throw AppException.of('error.notFound', { resource: 'playbookRule' }, 404);
      }
    }

    const members = await this.prisma.trade.findMany({
      where: trade.decisionId ? { decisionId: trade.decisionId } : { id: tradeId },
      select: MEMBER_SELECT,
    });
    const manualByRule = new Map(dto.checks.map((c) => [c.ruleId, c.status]));

    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const m of members) {
      ops.push(this.prisma.trade.update({ where: { id: m.id }, data: { playbookId: dto.playbookId } }));
      ops.push(this.prisma.tradeRuleCheck.deleteMany({ where: { tradeId: m.id } }));
      if (dto.playbookId) {
        const signals = memberSignals(m);
        const data = rules.flatMap((r) => {
          if (r.autoCheckKey) {
            return [{ tradeId: m.id, ruleId: r.id, status: deriveAutoCheck(r.autoCheckKey, signals), auto: true }];
          }
          const manual = manualByRule.get(r.id);
          return manual ? [{ tradeId: m.id, ruleId: r.id, status: manual, auto: false }] : [];
        });
        if (data.length) ops.push(this.prisma.tradeRuleCheck.createMany({ data }));
      }
    }
    await this.prisma.$transaction(ops);

    return this.getTradePlaybook(tradeId);
  }

  /** The trade-detail playbook block for one trade (playbook + rules + this trade's checks). */
  async getTradePlaybook(tradeId: string): Promise<TradePlaybookDto | null> {
    const trade = await this.prisma.trade.findUnique({
      where: { id: tradeId },
      select: {
        playbookId: true,
        playbook: { include: { rules: { orderBy: { sortOrder: 'asc' } } } },
        ruleChecks: { select: { ruleId: true, status: true, auto: true } },
      },
    });
    if (!trade) throw AppException.of('error.notFound', { resource: 'trade' }, 404);
    return buildTradePlaybookDto(trade);
  }

  /**
   * The setup matching an untagged trade's own `.twconfig` order-event note:
   * offered on the trade card as a one-click assign, never auto-applied. Null when the trade
   * is already tagged, has no `.twconfig` note, or no matching (non-archived) playbook exists.
   */
  async suggestedPlaybookFor(trade: {
    playbookId: string | null;
    accountId: string;
    openedAtUtc: Date;
    closedAtUtc: Date | null;
  }): Promise<PlaybookDto | null> {
    if (trade.playbookId) return null;
    // Order placement can precede the opening fill — widen the lower bound a little.
    const from = new Date(trade.openedAtUtc.getTime() - 5 * 60_000);
    const to = trade.closedAtUtc ?? new Date();
    const events = await this.prisma.orderEvent.findMany({
      where: { accountId: trade.accountId, note: { endsWith: '.twconfig' }, eventTimeUtc: { gte: from, lte: to } },
      select: { note: true },
    });
    if (events.length === 0) return null;

    const counts = new Map<string, number>();
    for (const e of events) if (e.note) counts.set(e.note, (counts.get(e.note) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!top) return null;

    const pb = await this.prisma.playbook.findFirst({
      where: { archived: false, name: { equals: twconfigLabel(top), mode: 'insensitive' } },
      include: { rules: { orderBy: { sortOrder: 'asc' } } },
    });
    return pb ? toPlaybookDto(pb) : null;
  }

  private async getPlaybook(id: string): Promise<PlaybookDto> {
    const pb = await this.prisma.playbook.findUnique({
      where: { id },
      include: { rules: { orderBy: { sortOrder: 'asc' } }, _count: { select: { trades: true } } },
    });
    if (!pb) throw AppException.of('error.notFound', { resource: 'playbook' }, 404);
    return toPlaybookDto(pb, pb._count.trades);
  }

  private async ensureExists(id: string): Promise<void> {
    const pb = await this.prisma.playbook.findUnique({ where: { id }, select: { id: true } });
    if (!pb) throw AppException.of('error.notFound', { resource: 'playbook' }, 404);
  }

  private async ensureRule(playbookId: string, ruleId: string): Promise<void> {
    const rule = await this.prisma.playbookRule.findFirst({ where: { id: ruleId, playbookId }, select: { id: true } });
    if (!rule) throw AppException.of('error.notFound', { resource: 'playbookRule' }, 404);
  }
}
