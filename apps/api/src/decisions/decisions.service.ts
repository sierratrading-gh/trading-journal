import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, Trade } from '@prisma/client';
import type { DecisionDetailDto, DecisionListItemDto, DecisionMemberDto } from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AppException } from '../common/app-error';
import { decToNum, decToNumReq } from '../common/decimal';
import { canonicalContract } from '../symbology/futures';
import { clusterDecisions, type ClusterableTrade } from './clustering';

/**
 * Chains longer than this between consecutive opens are implausible, so regrouping a
 * padded window can never split a cluster that straddles the window edge.
 */
const REGROUP_WINDOW_PAD_MS = 10 * 60 * 1000;

type MemberTrade = Trade & { account: { identifier: string } };

/**
 * Derives DECISIONS — the logical trades a copy-fleet replicates — from reconstructed
 * per-account trades. Grouping is recomputed after every
 * reconstruction pass, deterministic and idempotent, exactly like trades themselves:
 * decisions are upserted by a stable key, members re-pointed, and empty decisions
 * removed. Aggregates are computed on read so they are always consistent with members.
 */
@Injectable()
export class DecisionsService {
  private readonly logger = new Logger(DecisionsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Re-derive decision membership for trades opening inside `window` (padded), or for
   * ALL trades when no window is given. Called after reconstruction wherever trades can
   * appear or be re-keyed: live ingest, CSV import, reconcile, and the recompute script.
   */
  async regroup(window?: { fromUtc: Date; toUtc: Date }): Promise<{ decisions: number; trades: number }> {
    const where: Prisma.TradeWhereInput = window
      ? {
          openedAtUtc: {
            gte: new Date(window.fromUtc.getTime() - REGROUP_WINDOW_PAD_MS),
            lte: new Date(window.toUtc.getTime() + REGROUP_WINDOW_PAD_MS),
          },
        }
      : {};
    const trades = await this.prisma.trade.findMany({
      where,
      select: {
        id: true,
        accountId: true,
        contractSymbol: true,
        direction: true,
        openedAtUtc: true,
        decisionId: true,
        decisionOverrideKey: true,
      },
    });

    const clusterable: ClusterableTrade[] = trades.map((t) => ({
      id: t.id,
      accountId: t.accountId,
      canonicalSymbol: canonicalContract(t.contractSymbol, t.openedAtUtc.getUTCFullYear()),
      direction: t.direction,
      openedAtMs: t.openedAtUtc.getTime(),
      overrideKey: t.decisionOverrideKey,
    }));
    const clusters = clusterDecisions(clusterable);

    // Steady-state fast path: a cluster whose members ALL already point at a decision
    // with the cluster's key needs nothing — the regroup after every live fill batch
    // then costs two reads and zero writes.
    const currentByTrade = new Map(trades.map((t) => [t.id, t.decisionId]));
    const referencedIds = [...new Set(trades.map((t) => t.decisionId).filter((d): d is string => d !== null))];
    const referenced = referencedIds.length
      ? await this.prisma.decision.findMany({ where: { id: { in: referencedIds } }, select: { id: true, key: true } })
      : [];
    const keyByDecisionId = new Map(referenced.map((d) => [d.id, d.key]));

    let reassigned = 0;
    for (const c of clusters) {
      const aligned = c.tradeIds.every((id) => {
        const did = currentByTrade.get(id);
        return did != null && keyByDecisionId.get(did) === c.key;
      });
      if (aligned) continue;
      const decision = await this.prisma.decision.upsert({
        where: { key: c.key },
        create: {
          key: c.key,
          canonicalSymbol: c.canonicalSymbol,
          direction: c.direction as Prisma.DecisionUncheckedCreateInput['direction'],
          anchorOpenedAtUtc: new Date(c.anchorOpenedAtMs),
        },
        update: {},
        select: { id: true },
      });
      const stale = c.tradeIds.filter((id) => currentByTrade.get(id) !== decision.id);
      if (stale.length > 0) {
        await this.prisma.trade.updateMany({
          where: { id: { in: stale } },
          data: { decisionId: decision.id },
        });
        reassigned += stale.length;
        if (c.tradeIds.length > 1) {
          await this.propagateClusterAnnotations(c.tradeIds);
        }
      }
    }

    // Decisions that lost their last member (membership moved to a re-anchored cluster,
    // or their trades were deleted) are removed globally — cheap, and keeps the table
    // exactly the set of non-empty clusters.
    const removed = await this.prisma.decision.deleteMany({ where: { trades: { none: {} } } });
    if (reassigned > 0 || removed.count > 0) {
      this.logger.log(
        `Decision regroup: ${clusters.length} cluster(s), ${reassigned} trade(s) re-pointed, ${removed.count} empty decision(s) removed.`,
      );
    }
    return { decisions: clusters.length, trades: reassigned };
  }

  /**
   * Backfill decision-level user annotations (`confidence`, `planning`, `reviewedAt`,
   * `playbookId`, and tags) from already-annotated siblings onto newly attached/unset
   * members of a fleet decision. Only fills `null` / empty slots so explicit values are
   * never overwritten. Runs only when a cluster's membership actually changed.
   */
  private async propagateClusterAnnotations(tradeIds: string[]): Promise<void> {
    const members = await this.prisma.trade.findMany({
      where: { id: { in: tradeIds } },
      select: {
        id: true,
        confidence: true,
        planning: true,
        reviewedAt: true,
        playbookId: true,
        tags: { select: { tagId: true } },
      },
      orderBy: [{ openedAtUtc: 'asc' }, { id: 'asc' }],
    });
    if (members.length < 2) return;

    const donorConfidence = members.find((m) => m.confidence != null)?.confidence ?? null;
    if (donorConfidence != null) {
      const missing = members.filter((m) => m.confidence == null).map((m) => m.id);
      if (missing.length > 0) {
        await this.prisma.trade.updateMany({
          where: { id: { in: missing } },
          data: { confidence: donorConfidence },
        });
      }
    }

    const donorPlanning = members.find((m) => m.planning != null)?.planning ?? null;
    if (donorPlanning != null) {
      const missing = members.filter((m) => m.planning == null).map((m) => m.id);
      if (missing.length > 0) {
        await this.prisma.trade.updateMany({
          where: { id: { in: missing } },
          data: { planning: donorPlanning },
        });
      }
    }

    const donorReviewedAt = members.find((m) => m.reviewedAt != null)?.reviewedAt ?? null;
    if (donorReviewedAt != null) {
      const missing = members.filter((m) => m.reviewedAt == null).map((m) => m.id);
      if (missing.length > 0) {
        await this.prisma.trade.updateMany({
          where: { id: { in: missing } },
          data: { reviewedAt: donorReviewedAt },
        });
      }
    }

    const donorPlaybookId = members.find((m) => m.playbookId != null)?.playbookId ?? null;
    if (donorPlaybookId != null) {
      const missing = members.filter((m) => m.playbookId == null).map((m) => m.id);
      if (missing.length > 0) {
        await this.prisma.trade.updateMany({
          where: { id: { in: missing } },
          data: { playbookId: donorPlaybookId },
        });
      }
    }

    const donorTagIds = [...new Set(members.flatMap((m) => m.tags.map((t) => t.tagId)))];
    if (donorTagIds.length > 0) {
      const untagged = members.filter((m) => m.tags.length === 0).map((m) => m.id);
      if (untagged.length > 0) {
        await this.prisma.tradeTag.createMany({
          data: untagged.flatMap((tradeId) => donorTagIds.map((tagId) => ({ tradeId, tagId }))),
          skipDuplicates: true,
        });
      }
    }
  }

  /**
   * Merge trades into ONE manual decision — the user's correction for what timing
   * cannot resolve (e.g. a slow copier echo, or a deliberate multi-account entry that
   * IS one decision). All trades must share a canonical contract and direction; they
   * receive a shared override key that beats the burst heuristic on every regroup.
   */
  async merge(tradeIds: string[]): Promise<{ decisionId: string }> {
    const trades = await this.loadForOverride(tradeIds);
    if (trades.length < 2) throw AppException.of('error.validation', { field: 'tradeIds' });
    const canon = (t: (typeof trades)[number]): string =>
      `${canonicalContract(t.contractSymbol, t.openedAtUtc.getUTCFullYear())}|${t.direction}`;
    const first = canon(trades[0]!);
    if (!trades.every((t) => canon(t) === first)) {
      throw AppException.of('error.decisions.mergeIncompatible', {});
    }
    const overrideKey = `grp:${randomUUID()}`;
    await this.prisma.trade.updateMany({
      where: { id: { in: trades.map((t) => t.id) } },
      data: { decisionOverrideKey: overrideKey },
    });
    await this.regroupAround(trades.map((t) => t.openedAtUtc));
    const updated = await this.prisma.trade.findUniqueOrThrow({
      where: { id: trades[0]!.id },
      select: { decisionId: true },
    });
    return { decisionId: updated.decisionId! };
  }

  /**
   * Split a decision into singletons: every member gets its own unique override key,
   * so the burst heuristic can never re-merge them (that's the point — the user has
   * said these simultaneous entries were NOT one copied decision).
   */
  async split(decisionId: string): Promise<{ trades: number }> {
    const members = await this.prisma.trade.findMany({
      where: { decisionId },
      select: { id: true, openedAtUtc: true },
    });
    if (members.length === 0) throw AppException.of('error.notFound', { resource: 'decision' }, 404);
    for (const m of members) {
      await this.prisma.trade.update({
        where: { id: m.id },
        data: { decisionOverrideKey: `solo:${randomUUID()}` },
      });
    }
    await this.regroupAround(members.map((m) => m.openedAtUtc));
    return { trades: members.length };
  }

  /** Clear the manual override on a decision's members — back to automatic clustering. */
  async reset(decisionId: string): Promise<{ trades: number }> {
    const members = await this.prisma.trade.findMany({
      where: { decisionId },
      select: { id: true, openedAtUtc: true },
    });
    if (members.length === 0) throw AppException.of('error.notFound', { resource: 'decision' }, 404);
    await this.prisma.trade.updateMany({
      where: { id: { in: members.map((m) => m.id) } },
      data: { decisionOverrideKey: null },
    });
    await this.regroupAround(members.map((m) => m.openedAtUtc));
    return { trades: members.length };
  }

  private async loadForOverride(tradeIds: string[]) {
    return this.prisma.trade.findMany({
      where: { id: { in: tradeIds } },
      select: { id: true, contractSymbol: true, direction: true, openedAtUtc: true },
    });
  }

  /** Regroup the window spanning the given open times (padded inside regroup). */
  private async regroupAround(opens: Date[]): Promise<void> {
    const times = opens.map((d) => d.getTime());
    await this.regroup({ fromUtc: new Date(Math.min(...times)), toUtc: new Date(Math.max(...times)) });
  }

  async list(query: { from?: string; to?: string; status?: 'open' | 'closed' }): Promise<DecisionListItemDto[]> {
    const where: Prisma.DecisionWhereInput = {};
    if (query.from || query.to) {
      where.anchorOpenedAtUtc = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }
    const decisions = await this.prisma.decision.findMany({
      where,
      include: { trades: { include: { account: { select: { identifier: true } } } } },
      orderBy: { anchorOpenedAtUtc: 'desc' },
    });
    const items = decisions
      .filter((d) => d.trades.length > 0)
      .map((d) => this.toListItem(d.id, d.key, d.canonicalSymbol, d.direction, d.anchorOpenedAtUtc, d.trades));
    return query.status ? items.filter((i) => i.status === query.status) : items;
  }

  async detail(id: string): Promise<DecisionDetailDto> {
    const decision = await this.prisma.decision.findUnique({
      where: { id },
      include: { trades: { include: { account: { select: { identifier: true } } } } },
    });
    if (!decision || decision.trades.length === 0) {
      throw AppException.of('error.notFound', { resource: 'decision' }, 404);
    }
    const base = this.toListItem(
      decision.id,
      decision.key,
      decision.canonicalSymbol,
      decision.direction,
      decision.anchorOpenedAtUtc,
      decision.trades,
    );
    return { ...base, members: this.toMembers(decision.direction, decision.trades) };
  }

  private toListItem(
    id: string,
    key: string,
    canonicalSymbol: string,
    direction: DecisionListItemDto['direction'],
    anchorOpenedAtUtc: Date,
    members: MemberTrade[],
  ): DecisionListItemDto {
    const anyOpen = members.some((t) => t.status === 'open');
    const closes = members.map((t) => t.closedAtUtc).filter((c): c is Date => c !== null);
    const entries = members.map((t) => decToNumReq(t.avgEntry));
    const nets = members.map((t) => decToNum(t.netPnl)).filter((n): n is number => n !== null);
    const grosses = members.map((t) => decToNum(t.grossPnl)).filter((n): n is number => n !== null);
    // Per-member dispersion of realized P/L, preferring net, falling back to gross.
    const perMemberPnl = members
      .map((t) => decToNum(t.netPnl) ?? decToNum(t.grossPnl))
      .filter((n): n is number => n !== null);
    return {
      id,
      key,
      manual: key.startsWith('decm:'),
      canonicalSymbol,
      direction,
      anchorOpenedAtUtc: anchorOpenedAtUtc.toISOString(),
      closedAtUtc: anyOpen || closes.length === 0 ? null : new Date(Math.max(...closes.map((c) => c.getTime()))).toISOString(),
      status: anyOpen ? 'open' : 'closed',
      memberCount: members.length,
      accountCount: new Set(members.map((t) => t.accountId)).size,
      qtyTotal: members.reduce((s, t) => s + t.qtyTotal, 0),
      netPnl: nets.length > 0 ? round2(nets.reduce((s, n) => s + n, 0)) : null,
      grossPnl: grosses.length > 0 ? round2(grosses.reduce((s, n) => s + n, 0)) : null,
      entrySpreadPoints: entries.length > 1 ? Math.max(...entries) - Math.min(...entries) : null,
      pnlSpreadUsd: perMemberPnl.length > 1 ? round2(Math.max(...perMemberPnl) - Math.min(...perMemberPnl)) : null,
    };
  }

  private toMembers(direction: string, members: MemberTrade[]): DecisionMemberDto[] {
    const entries = members.map((t) => decToNumReq(t.avgEntry));
    const median = medianOf(entries);
    return members
      .map((t) => {
        const entry = decToNumReq(t.avgEntry);
        // Positive = worse than the fleet median: paid up on longs, sold down on shorts.
        const delta = median === null ? null : direction === 'short' ? median - entry : entry - median;
        return {
          tradeId: t.id,
          accountId: t.accountId,
          accountIdentifier: t.account.identifier,
          contractSymbol: t.contractSymbol,
          status: t.status,
          openedAtUtc: t.openedAtUtc.toISOString(),
          closedAtUtc: t.closedAtUtc ? t.closedAtUtc.toISOString() : null,
          qtyTotal: t.qtyTotal,
          openQty: t.openQty,
          avgEntry: entry,
          avgExit: decToNum(t.avgExit),
          netPnl: decToNum(t.netPnl),
          grossPnl: decToNum(t.grossPnl),
          entryDeltaPoints: delta,
        };
      })
      .sort((a, b) => a.openedAtUtc.localeCompare(b.openedAtUtc) || a.accountIdentifier.localeCompare(b.accountIdentifier));
  }
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
