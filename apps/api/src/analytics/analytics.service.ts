import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  summarize,
  equityCurve,
  pnlHistogram,
  rHistogram,
  maeStopAnalysis,
  sequenceWhatIf,
  monteCarloDecisions,
  playbookRuleEdge,
  eRatioCurves,
  cusumEdgeDecay,
  computeRollingTrends,
  durationBucketKey,
  localPartsInTz,
  RTH_OPEN,
  RTH_CLOSE,
  type AnalyticsTradeInput,
  type AnalyticsQuery,
  type AnalyticsSummaryDto,
  type AnalyticsBreakdownDto,
  type BreakdownDimension,
  type CrossMatrixAxisItem,
  type CrossMatrixCell,
  type CrossMatrixDto,
  type GroupStat,
  type LocalParts,
  type DayTypeDto,
  type PlaybookEdgeAnalysis,
  type RollingTrendsResult,
  type RuleEdgeInput,
  type ScatterTradePoint,
  type TradeScatterDto,
  type ERatioInput,
  type ExcursionCurvePoint,
  type EdgeDecayInput,
} from '@trading-journal/shared';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { DayTypeService } from '../day-type/day-type.service';
import { decToNum, decToNumReq } from '../common/decimal';

/** The trade columns every report aggregates over (kept narrow for speed). */
const TRADE_SELECT = {
  id: true,
  contractSymbol: true,
  decisionId: true,
  closedAtUtc: true,
  openedAtUtc: true,
  netPnl: true,
  grossPnl: true,
  qtyTotal: true,
  totalCommission: true,
  totalFees: true,
  durationSec: true,
  direction: true,
  mfeUsd: true,
  maeUsd: true,
  mfeEfficiency: true,
  bestExitUsd: true,
  postExitMfeUsd: true,
  postExitMaeUsd: true,
  excursionCurve: true,
  initialRiskUsd: true,
  riskSource: true,
  exitType: true,
  playbookId: true,
  planning: true,
  confidence: true,
  playbook: { select: { id: true, name: true, color: true } },
  ruleChecks: { select: { ruleId: true, status: true, rule: { select: { label: true, sortOrder: true } } } },
  instrument: { select: { symbolRoot: true, currency: true, tickSize: true, pointValue: true } },
  account: { select: { id: true, identifier: true } },
  tags: { select: { tag: { select: { id: true, type: true, name: true } } } },
} satisfies Prisma.TradeSelect;

type TradeRow = Prisma.TradeGetPayload<{ select: typeof TRADE_SELECT }>;

/**
 * Merge copy-fleet members into one row per decision — the honest statistical unit
 * (a decision mirrored across N accounts is ONE observation; pooling the rows inflates
 * every √N-based measure by ~√N). Ungrouped trades pass through as themselves.
 * Merge semantics mirror the decision views:
 *  - opened = earliest member, closed = latest; duration = that full span;
 *  - money fields are sums; net P/L only when EVERY member has one (else null, and the
 *    engine's gross fallback applies to the summed gross — bases are never mixed);
 *  - excursion USD sums (fleet-sized, like the P/L); efficiency = mean of known values;
 *  - initial risk USD sums only when EVERY member has one (all-or-none, like net P/L —
 *    a partially-covered fleet would misstate the decision's R denominator); exit type
 *    is the modal member value (fleet exits can genuinely diverge);
 *  - tags = union of member tags (annotations may sit on any copy);
 *  - account/instrument/direction come from the first member (identical across copies;
 *    the account dimension never uses merged rows — see breakdown()).
 */
export function mergeDecisionRows(rows: TradeRow[]): TradeRow[] {
  const byKey = new Map<string, TradeRow[]>();
  for (const row of rows) {
    // Synthetic key for not-yet-grouped trades: they merge with nothing.
    const key = row.decisionId ?? `__solo__:${row.account.id}:${row.openedAtUtc.toISOString()}:${row.qtyTotal}`;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }

  const merged: TradeRow[] = [];
  for (const members of byKey.values()) {
    if (members.length === 1) {
      merged.push(members[0]!);
      continue;
    }
    const openedAtUtc = new Date(Math.min(...members.map((m) => m.openedAtUtc.getTime())));
    const closes = members.map((m) => m.closedAtUtc).filter((c): c is Date => c !== null);
    const closedAtUtc = closes.length === members.length ? new Date(Math.max(...closes.map((c) => c.getTime()))) : null;
    const sum = (pick: (m: TradeRow) => Prisma.Decimal | null | undefined): Prisma.Decimal | null => {
      const values = members.map(pick).filter((v): v is Prisma.Decimal => v != null);
      return values.length === 0 ? null : values.reduce((s, v) => s.add(v), new Prisma.Decimal(0));
    };
    const nets = members.map((m) => m.netPnl);
    const efficiencies = members
      .map((m) => m.mfeEfficiency)
      .filter((v): v is Prisma.Decimal => v !== null);
    const tags = [...new Map(members.flatMap((m) => m.tags).map((t) => [t.tag.id, t])).values()];
    const exitCounts = new Map<string, number>();
    for (const m of members) {
      if (m.exitType) exitCounts.set(m.exitType, (exitCounts.get(m.exitType) ?? 0) + 1);
    }
    const modalExit = [...exitCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    // Playbook is per-trade but copies share the assignment (it cascades to all members),
    // so the modal member's setup + rule checks represent the decision (like exitType).
    const pbCounts = new Map<string, number>();
    for (const m of members) if (m.playbookId) pbCounts.set(m.playbookId, (pbCounts.get(m.playbookId) ?? 0) + 1);
    const modalPbId = [...pbCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const modalMember = modalPbId ? members.find((m) => m.playbookId === modalPbId) : undefined;
    merged.push({
      id: members[0]!.id,
      contractSymbol: members[0]!.contractSymbol,
      decisionId: members[0]!.decisionId,
      openedAtUtc,
      closedAtUtc,
      netPnl: nets.every((n) => n !== null) ? sum((m) => m.netPnl) : null,
      grossPnl: sum((m) => m.grossPnl),
      qtyTotal: members.reduce((s, m) => s + m.qtyTotal, 0),
      totalCommission: sum((m) => m.totalCommission) ?? new Prisma.Decimal(0),
      totalFees: sum((m) => m.totalFees) ?? new Prisma.Decimal(0),
      durationSec: closedAtUtc ? Math.round((closedAtUtc.getTime() - openedAtUtc.getTime()) / 1000) : null,
      direction: members[0]!.direction,
      mfeUsd: sum((m) => m.mfeUsd),
      maeUsd: sum((m) => m.maeUsd),
      // best-exit USD sums (fleet-sized, like the P/L and excursion figures).
      bestExitUsd: sum((m) => m.bestExitUsd),
      postExitMfeUsd: sum((m) => m.postExitMfeUsd),
      postExitMaeUsd: sum((m) => m.postExitMaeUsd),
      mfeEfficiency:
        efficiencies.length > 0
          ? efficiencies.reduce((s, v) => s.add(v), new Prisma.Decimal(0)).div(efficiencies.length)
          : null,
      initialRiskUsd: members.every((m) => m.initialRiskUsd !== null) ? sum((m) => m.initialRiskUsd) : null,
      // Weakest link: one modelled member makes the merged decision's risk modelled, so a
      // fleet's coverage split can never read as better-evidenced than its worst copy.
      riskSource: members.some((m) => m.riskSource === 'estimated')
        ? 'estimated'
        : (members.find((m) => m.riskSource !== null)?.riskSource ?? null),
      exitType: modalExit as TradeRow['exitType'],
      playbookId: modalPbId,
      playbook: modalMember?.playbook ?? null,
      // Planned/unplanned also cascades to every copy, so any member's value is the
      // decision's — take the first one that's set.
      planning: members.find((m) => m.planning !== null)?.planning ?? null,
      // Confidence cascades the same way — any rated member carries the decision's rating.
      confidence: members.find((m) => m.confidence !== null)?.confidence ?? null,
      ruleChecks: modalMember?.ruleChecks ?? [],
      // Excursion curve is per-contract (§4.8), so copies of one decision share it — take the
      // first member's as the decision's representative (like the modal setup), not a sum.
      excursionCurve: members[0]!.excursionCurve,
      instrument: members[0]!.instrument,
      account: members[0]!.account,
      tags,
    });
  }
  return merged;
}

/** Group trades with no tag of the requested type under one auditable bucket. */
const UNTAGGED_KEY = '__untagged__';

/**
 * Parse a stored `excursionCurve` JSON value (`[{ h, mfe, mae }]`, per-contract points)
 * into the E-ratio engine's shape. Tolerant of null / legacy rows → empty (excluded).
 */
function parseExcursionCurve(value: Prisma.JsonValue | null | undefined): ExcursionCurvePoint[] {
  if (!Array.isArray(value)) return [];
  const out: ExcursionCurvePoint[] = [];
  for (const p of value) {
    if (p && typeof p === 'object' && !Array.isArray(p)) {
      const { h, mfe, mae } = p as Record<string, unknown>;
      if (typeof h === 'number' && typeof mfe === 'number' && typeof mae === 'number') {
        out.push({ horizonSec: h, mfePoints: mfe, maePoints: mae });
      }
    }
  }
  return out;
}

// Session bounds in exchange-local minutes-of-day, derived from the RTH constants.
const RTH_OPEN_MIN = RTH_OPEN.hour * 60 + RTH_OPEN.minute; // 09:30
const RTH_CLOSE_MIN = RTH_CLOSE.hour * 60 + RTH_CLOSE.minute; // 16:00
const PREMARKET_OPEN_MIN = 4 * 60; // 04:00 ET

/** Coarse session bucket for a local wall-clock time (RTH cash session vs. around it). */
function sessionKey(hour: number, minute: number): string {
  const mins = hour * 60 + minute;
  if (mins >= RTH_OPEN_MIN && mins < RTH_CLOSE_MIN) return 'rth';
  if (mins >= PREMARKET_OPEN_MIN && mins < RTH_OPEN_MIN) return 'premarket';
  return 'overnight';
}

/** The Sunday-start week ("YYYY-MM-DD") containing a local date. UTC-midnight label math (DST-free). */
function weekStartYmd(p: LocalParts): string {
  const [y, m, d] = p.ymd.split('-').map(Number) as [number, number, number];
  const start = new Date(Date.UTC(y, m - 1, d - p.weekday));
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${start.getUTCFullYear()}-${pad(start.getUTCMonth() + 1)}-${pad(start.getUTCDate())}`;
}

@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly dayType: DayTypeService,
  ) {}

  /**
   * Overview scorecard + equity/drawdown curve + P/L distribution for the filter.
   * One round trip powers the Overview, equity and distribution sections.
   */
  async summary(query: AnalyticsQuery): Promise<AnalyticsSummaryDto> {
    const net = query.net !== false;
    const tz = (await this.settings.get()).displayTimezone;
    const fetched = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    const dayTypeMap = await this.loadDayTypeMapIfNeeded(fetched, query, tz);
    // Filter decisions after merging so unioned fleet annotations (tags/playbook/planning/confidence) match cleanly.
    const decisionRows = this.applyDimensionFilters(mergeDecisionRows(fetched), query, tz, dayTypeMap);
    const rawRows = this.applyDimensionFilters(fetched, query, tz, dayTypeMap);
    const rows = query.unit === 'decision' ? decisionRows : rawRows;
    // P/L denomination (§4.8): dollars (default), points, or ticks — applied to every money
    // figure so the whole report reads in the chosen unit. maeStop stays per-contract ticks.
    const denom = query.denom ?? 'currency';
    const inputs = rows.map((r) => this.toInput(r, net, denom));
    // Sweeney MAE / stop analysis (§4.2): per-contract adverse heat in ticks, on the same
    // (unit-respecting) rows as the scorecard — pass decision-level for honest quantiles.
    const maeStop = maeStopAnalysis(
      rows.map((r, i) => ({ pnl: inputs[i]!.pnl, maeTicks: this.maeTicksPerContract(r) })),
    );
    // Sequence what-if (§4.4): replay each trading day (local tz, keyed on close) under
    // stopping rules. Same unit-respecting rows — decision unit is the honest sequence.
    const sequence = sequenceWhatIf(
      rows.flatMap((r, i) =>
        r.closedAtUtc
          ? [{ dayKey: localPartsInTz(r.closedAtUtc.getTime(), tz).ymd, closedAtSec: inputs[i]!.closedAtSec, pnl: inputs[i]!.pnl }]
          : [],
      ),
    );
    // Monte Carlo (§4.5): always on decision-level P/L in close order — resampling raw
    // account-trades would deflate the variance by ~√(fleet size).
    const orderedDecisions = decisionRows
      .map((r) => ({ row: r, input: this.toInput(r, net, denom) }))
      .sort((a, b) => a.input.closedAtSec - b.input.closedAtSec);
    const monteCarlo = monteCarloDecisions(orderedDecisions.map((d) => d.input.pnl));
    // CUSUM edge-decay (§4.8): decision-level (denominator rule) in close order, each decision
    // tagged with its ET close-day structure so change points can be attributed to a faded edge
    // vs a day-type regime shift. Reuses the day-type map keyed on the same close-day as §4.3.
    const decisionDays = [
      ...new Set(orderedDecisions.flatMap((d) => (d.row.closedAtUtc ? [localPartsInTz(d.row.closedAtUtc.getTime(), tz).ymd] : []))),
    ];
    const structureMap = await this.dayType.mapForDates(decisionDays);
    const edgeDecay = cusumEdgeDecay(
      orderedDecisions.map((d): EdgeDecayInput => {
        const ymd = d.row.closedAtUtc ? localPartsInTz(d.row.closedAtUtc.getTime(), tz).ymd : null;
        return { pnl: d.input.pnl, date: ymd, dayStructure: ymd ? (structureMap.get(ymd)?.structure ?? null) : null };
      }),
    );
    // E-ratio curves per setup (§4.8): ATR-normalized entry edge over holding time. The
    // stored per-contract excursion curve ÷ the trade's day ATR (keyed on the ET close-day,
    // like the day-type breakdown). Per-distribution stat → runs on the unit-respecting rows.
    const atrByDate = await this.dayType.atrByDate([
      ...new Set(rows.flatMap((r) => (r.closedAtUtc ? [localPartsInTz(r.closedAtUtc.getTime(), tz).ymd] : []))),
    ]);
    const eRatio = eRatioCurves(
      rows.map((r): ERatioInput => {
        const ymd = r.closedAtUtc ? localPartsInTz(r.closedAtUtc.getTime(), tz).ymd : null;
        return {
          playbookId: r.playbookId,
          playbookName: r.playbook?.name ?? null,
          playbookColor: r.playbook?.color ?? null,
          atrPoints: ymd ? (atrByDate.get(ymd) ?? null) : null,
          curve: parseExcursionCurve(r.excursionCurve),
        };
      }),
    );
    return {
      stats: summarize(inputs),
      equity: equityCurve(inputs),
      histogram: pnlHistogram(inputs),
      rHistogram: rHistogram(inputs),
      maeStop,
      sequence,
      monteCarlo,
      eRatio,
      edgeDecay,
      currency: rows[0]?.instrument.currency ?? null,
    };
  }

  /**
   * Two-way cross-analysis matrix (`rowDim × colDim`): computes per-cell stats across
   * the intersection of any two breakdown dimensions on the filtered trade set.
   */
  async crossMatrix(
    rowDimension: BreakdownDimension,
    colDimension: BreakdownDimension,
    query: AnalyticsQuery,
  ): Promise<CrossMatrixDto> {
    const net = query.net !== false;
    const denom = query.denom ?? 'currency';
    const tz = (await this.settings.get()).displayTimezone;
    const fetched = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    const needDayTypes =
      rowDimension === 'dayType' ||
      rowDimension === 'econDay' ||
      colDimension === 'dayType' ||
      colDimension === 'econDay' ||
      Boolean(query.dayTypes?.length) ||
      Boolean(query.econDays?.length);
    const dayTypeMap = needDayTypes
      ? await this.dayType.mapForDates([
          ...new Set(fetched.map((r) => localPartsInTz((r.closedAtUtc ?? r.openedAtUtc).getTime(), tz).ymd)),
        ])
      : undefined;

    const useRaw = rowDimension === 'account' || colDimension === 'account' || query.unit !== 'decision';
    const baseRows = useRaw ? fetched : mergeDecisionRows(fetched);
    const rows = this.applyDimensionFilters(baseRows, query, tz, dayTypeMap);

    const rowLabels = new Map<string, { label: string; count: number }>();
    const colLabels = new Map<string, { label: string; count: number }>();
    const cellInputs = new Map<string, AnalyticsTradeInput[]>();

    for (const r of rows) {
      const input = this.toInput(r, net, denom);
      const rKeys = this.dimensionKeys(r, rowDimension, tz, dayTypeMap);
      const cKeys = this.dimensionKeys(r, colDimension, tz, dayTypeMap);
      for (const rk of rKeys) {
        const ra = rowLabels.get(rk.key) ?? { label: rk.label, count: 0 };
        ra.count++;
        rowLabels.set(rk.key, ra);
      }
      for (const ck of cKeys) {
        const ca = colLabels.get(ck.key) ?? { label: ck.label, count: 0 };
        ca.count++;
        colLabels.set(ck.key, ca);
      }
      for (const rk of rKeys) {
        for (const ck of cKeys) {
          const cellKey = `${rk.key}\u0000${ck.key}`;
          const list = cellInputs.get(cellKey);
          if (list) list.push(input);
          else cellInputs.set(cellKey, [input]);
        }
      }
    }

    const rowItems: CrossMatrixAxisItem[] = [...rowLabels.entries()]
      .map(([key, v]) => ({ key, label: v.label, tradeCount: v.count }))
      .sort((a, b) => b.tradeCount - a.tradeCount || a.label.localeCompare(b.label))
      .slice(0, 24);
    const colItems: CrossMatrixAxisItem[] = [...colLabels.entries()]
      .map(([key, v]) => ({ key, label: v.label, tradeCount: v.count }))
      .sort((a, b) => b.tradeCount - a.tradeCount || a.label.localeCompare(b.label))
      .slice(0, 24);

    const rowSet = new Set(rowItems.map((x) => x.key));
    const colSet = new Set(colItems.map((x) => x.key));
    const cells: CrossMatrixCell[] = [];

    for (const [ck, inputs] of cellInputs.entries()) {
      const [rowKey, colKey] = ck.split('\u0000') as [string, string];
      if (!rowSet.has(rowKey) || !colSet.has(colKey)) continue;
      const st = summarize(inputs);
      cells.push({
        rowKey,
        colKey,
        tradeCount: st.tradeCount,
        netPnl: st.netPnl,
        expectancy: st.expectancy,
        winRate: st.winRate,
        profitFactor: st.profitFactor,
        avgR: st.avgR,
      });
    }

    return {
      rowDimension,
      colDimension,
      rows: rowItems,
      cols: colItems,
      cells,
      currency: rows[0]?.instrument.currency ?? null,
    };
  }

  /**
   * Individual trade scatter points (MAE, MFE, Duration, P/L, R-multiple) for the
   * interactive Trade Explorer scatter plot (capped to the most recent 1,500 trades).
   */
  async tradeScatter(query: AnalyticsQuery): Promise<TradeScatterDto> {
    const net = query.net !== false;
    const denom = query.denom ?? 'currency';
    const tz = (await this.settings.get()).displayTimezone;
    const fetched = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    const dayTypeMap = await this.loadDayTypeMapIfNeeded(fetched, query, tz);
    const baseRows = query.unit === 'decision' ? mergeDecisionRows(fetched) : fetched;
    const rows = this.applyDimensionFilters(baseRows, query, tz, dayTypeMap);

    const sorted = [...rows].sort(
      (a, b) => (a.closedAtUtc ?? a.openedAtUtc).getTime() - (b.closedAtUtc ?? b.openedAtUtc).getTime(),
    );
    const sliced = sorted.length > 1500 ? sorted.slice(sorted.length - 1500) : sorted;

    const points: ScatterTradePoint[] = sliced.map((r) => {
      const inp = this.toInput(r, net, denom);
      const rMultiple =
        inp.initialRiskUsd !== null && inp.initialRiskUsd > 0
          ? Math.round((inp.pnl / inp.initialRiskUsd) * 100) / 100
          : null;
      return {
        id: r.id,
        contractSymbol: r.contractSymbol,
        symbolRoot: r.instrument.symbolRoot,
        closedAtSec: inp.closedAtSec,
        direction: r.direction as 'long' | 'short',
        pnl: Math.round(inp.pnl * 100) / 100,
        rMultiple,
        mfe: inp.mfeUsd !== null ? Math.round(Math.abs(inp.mfeUsd) * 100) / 100 : null,
        mae: inp.maeUsd !== null ? Math.round(Math.abs(inp.maeUsd) * 100) / 100 : null,
        durationSec: inp.durationSec,
      };
    });

    return {
      points,
      totalMatched: rows.length,
      currency: rows[0]?.instrument.currency ?? null,
    };
  }

  /**
   * Rolling N-trade performance trends (win rate, expectancy, profit factor) alongside
   * the full-period baseline.
   */
  async rollingTrends(query: AnalyticsQuery, windowSize = 20): Promise<RollingTrendsResult> {
    const net = query.net !== false;
    const denom = query.denom ?? 'currency';
    const tz = (await this.settings.get()).displayTimezone;
    const fetched = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    const dayTypeMap = await this.loadDayTypeMapIfNeeded(fetched, query, tz);
    const baseRows = query.unit === 'decision' ? mergeDecisionRows(fetched) : fetched;
    const rows = this.applyDimensionFilters(baseRows, query, tz, dayTypeMap);
    const inputs = rows.map((r) => this.toInput(r, net, denom));
    return computeRollingTrends(inputs, windowSize);
  }

  /**
   * Followed-vs-broken expectancy split per playbook rule — for each setup,
   * how trades where a rule was followed did vs where it was broken. A per-distribution stat,
   * so it follows the unit toggle (decision-merged rows carry the modal member's setup + checks).
   * R is derived net-based (like the stored rMultiple); expectancy follows the net/gross basis.
   */
  async playbookEdge(query: AnalyticsQuery): Promise<PlaybookEdgeAnalysis> {
    const net = query.net !== false;
    const tz = (await this.settings.get()).displayTimezone;
    const fetched = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    const dayTypeMap = await this.loadDayTypeMapIfNeeded(fetched, query, tz);
    const base = query.unit === 'decision' ? mergeDecisionRows(fetched) : fetched;
    const rows = this.applyDimensionFilters(base, query, tz, dayTypeMap);
    const inputs: RuleEdgeInput[] = [];
    for (const r of rows) {
      if (!r.playbookId || !r.playbook) continue;
      const gross = decToNum(r.grossPnl) ?? 0;
      const netPnl = decToNum(r.netPnl);
      const risk = decToNum(r.initialRiskUsd);
      inputs.push({
        playbookId: r.playbookId,
        playbookName: r.playbook.name,
        playbookColor: r.playbook.color,
        pnl: net ? (netPnl ?? gross) : gross,
        rMultiple: risk && risk > 0 ? (netPnl ?? gross) / risk : null,
        checks: r.ruleChecks.map((c) => ({
          ruleId: c.ruleId,
          ruleLabel: c.rule.label,
          ruleSort: c.rule.sortOrder,
          status: c.status,
        })),
      });
    }
    return playbookRuleEdge(inputs);
  }

  /**
   * Per-contract MAE in ticks (§4.2), normalized across instruments and size. maeUsd is
   * a size-scaled point-contract figure; dividing by peak size gives a per-contract
   * distance (exact for uniform-size trades, the running-average approximation for
   * scale-ins — same basis the excursion pass documents). Null when no market data.
   */
  private maeTicksPerContract(row: TradeRow): number | null {
    const maeUsd = decToNum(row.maeUsd);
    if (maeUsd === null || row.qtyTotal <= 0) return null;
    const pointValue = decToNumReq(row.instrument.pointValue);
    const tickSize = decToNumReq(row.instrument.tickSize);
    if (pointValue <= 0 || tickSize <= 0) return null;
    return maeUsd / (pointValue * tickSize) / row.qtyTotal;
  }

  /**
   * One dimension's breakdown: partition the filtered trades by the dimension's
   * key(s) and summarize each group. Tag dimensions are list-valued (a multi-tagged
   * trade is counted in every group + an "untagged" bucket), so group sums need not
   * reconcile to the portfolio total — surfaced in the UI.
   */
  async breakdown(
    dimension: BreakdownDimension,
    query: AnalyticsQuery,
    secondaryDimension?: BreakdownDimension,
  ): Promise<AnalyticsBreakdownDto> {
    const net = query.net !== false;
    const tz = (await this.settings.get()).displayTimezone;
    let rows = await this.prisma.trade.findMany({ where: this.buildWhere(query), select: TRADE_SELECT });
    // The account dimension is inherently per-account (a merged fleet row belongs to no
    // single account), so it always partitions raw trade rows regardless of the unit.
    if (query.unit === 'decision' && dimension !== 'account') rows = mergeDecisionRows(rows);

    const effectiveSecondary =
      secondaryDimension && secondaryDimension !== dimension ? secondaryDimension : undefined;

    // Preload day-type map when filtering OR grouping by dayType/econDay.
    const needDayType =
      dimension === 'dayType' ||
      dimension === 'econDay' ||
      effectiveSecondary === 'dayType' ||
      effectiveSecondary === 'econDay' ||
      Boolean(query.dayTypes?.length) ||
      Boolean(query.econDays?.length);
    let dayTypeMap: Map<string, DayTypeDto> | undefined;
    if (needDayType) {
      const days = new Set(rows.map((r) => localPartsInTz((r.closedAtUtc ?? r.openedAtUtc).getTime(), tz).ymd));
      dayTypeMap = await this.dayType.mapForDates([...days]);
    }

    rows = this.applyDimensionFilters(rows, query, tz, dayTypeMap);

    const denom = query.denom ?? 'currency';
    const groups = new Map<string, TradeRow[]>();
    const labels = new Map<string, string>();
    for (const row of rows) {
      for (const { key, label } of this.dimensionKeys(row, dimension, tz, dayTypeMap)) {
        const bucket = groups.get(key);
        if (bucket) bucket.push(row);
        else groups.set(key, [row]);
        labels.set(key, label);
      }
    }

    const groupStats: GroupStat[] = [...groups.entries()].map(([key, bucketRows]) => {
      const stats = summarize(bucketRows.map((r) => this.toInput(r, net, denom)));
      if (!effectiveSecondary) {
        return { key, label: labels.get(key) ?? key, stats };
      }
      const subGroups = new Map<string, AnalyticsTradeInput[]>();
      const subLabels = new Map<string, string>();
      for (const r of bucketRows) {
        const input = this.toInput(r, net, denom);
        for (const sub of this.dimensionKeys(r, effectiveSecondary, tz, dayTypeMap)) {
          const sb = subGroups.get(sub.key);
          if (sb) sb.push(input);
          else subGroups.set(sub.key, [input]);
          subLabels.set(sub.key, sub.label);
        }
      }
      const subgroups: GroupStat[] = [...subGroups.entries()].map(([sk, sInputs]) => ({
        key: sk,
        label: subLabels.get(sk) ?? sk,
        stats: summarize(sInputs),
      }));
      return { key, label: labels.get(key) ?? key, stats, subgroups };
    });

    return {
      dimension,
      secondaryDimension: effectiveSecondary ?? null,
      groups: groupStats,
      currency: rows[0]?.instrument.currency ?? null,
    };
  }

  private async loadDayTypeMapIfNeeded(
    rows: readonly TradeRow[],
    query: AnalyticsQuery,
    tz: string,
  ): Promise<Map<string, DayTypeDto> | undefined> {
    if (!query.dayTypes?.length && !query.econDays?.length) return undefined;
    const days = new Set(rows.map((r) => localPartsInTz((r.closedAtUtc ?? r.openedAtUtc).getTime(), tz).ymd));
    return this.dayType.mapForDates([...days]);
  }

  /**
   * Apply combinable page-wide dimension filters to `rows`. Executed after decision
   * merging so copy-fleet read-through annotations (tags, playbook, planning, confidence)
   * match consistently across both `trade` and `decision` units.
   */
  private applyDimensionFilters(
    rows: TradeRow[],
    query: AnalyticsQuery,
    tz: string,
    dayTypeMap?: Map<string, DayTypeDto>,
  ): TradeRow[] {
    const hasFilters =
      query.playbookIds?.length ||
      query.strategyTagIds?.length ||
      query.emotionTagIds?.length ||
      query.directions?.length ||
      query.sessions?.length ||
      query.hours?.length ||
      query.daysOfWeek?.length ||
      query.plannings?.length ||
      query.confidences?.length ||
      query.exitTypes?.length ||
      query.dayTypes?.length ||
      query.econDays?.length ||
      query.durationBuckets?.length;
    if (!hasFilters) return rows;

    const pbSet = query.playbookIds?.length ? new Set(query.playbookIds) : null;
    const stratSet = query.strategyTagIds?.length ? new Set(query.strategyTagIds) : null;
    const emoSet = query.emotionTagIds?.length ? new Set(query.emotionTagIds) : null;
    const dirSet = query.directions?.length ? new Set(query.directions) : null;
    const sessSet = query.sessions?.length ? new Set(query.sessions) : null;
    const hourSet = query.hours?.length ? new Set(query.hours) : null;
    const dowSet = query.daysOfWeek?.length ? new Set(query.daysOfWeek) : null;
    const planSet = query.plannings?.length ? new Set<string>(query.plannings) : null;
    const confSet = query.confidences?.length ? new Set<string>(query.confidences.map(String)) : null;
    const exitSet = query.exitTypes?.length ? new Set<string>(query.exitTypes) : null;
    const dtSet = query.dayTypes?.length ? new Set(query.dayTypes) : null;
    const econSet = query.econDays?.length ? new Set(query.econDays) : null;
    const durSet = query.durationBuckets?.length ? new Set(query.durationBuckets) : null;

    return rows.filter((row) => {
      if (dirSet && !dirSet.has(row.direction)) return false;

      if (pbSet) {
        const key = row.playbookId ?? UNTAGGED_KEY;
        if (!pbSet.has(key) && !(row.playbookId && pbSet.has(`pb:${row.playbookId}`))) return false;
      }

      if (stratSet) {
        const stratTags = row.tags.filter((t) => t.tag.type === 'strategy');
        const match =
          stratTags.length === 0
            ? stratSet.has(UNTAGGED_KEY)
            : stratTags.some((t) => stratSet.has(t.tag.id) || stratSet.has(`tag:${t.tag.id}`));
        if (!match) return false;
      }

      if (emoSet) {
        const emoTags = row.tags.filter((t) => t.tag.type === 'emotion');
        const match =
          emoTags.length === 0
            ? emoSet.has(UNTAGGED_KEY)
            : emoTags.some((t) => emoSet.has(t.tag.id) || emoSet.has(`tag:${t.tag.id}`));
        if (!match) return false;
      }

      if (planSet) {
        const key = row.planning ?? UNTAGGED_KEY;
        if (!planSet.has(key)) return false;
      }

      if (confSet) {
        const key = row.confidence !== null ? String(row.confidence) : 'unrated';
        if (!confSet.has(key) && !(row.confidence === null && confSet.has(UNTAGGED_KEY))) return false;
      }

      if (exitSet) {
        const key = row.exitType ?? UNTAGGED_KEY;
        if (!exitSet.has(key)) return false;
      }

      if (durSet && !durSet.has(durationBucketKey(row.durationSec))) return false;

      if (sessSet || hourSet || dowSet || dtSet || econSet) {
        const p = localPartsInTz((row.closedAtUtc ?? row.openedAtUtc).getTime(), tz);
        if (sessSet && !sessSet.has(sessionKey(p.hour, p.minute) as 'premarket' | 'rth' | 'overnight')) return false;
        if (hourSet && !hourSet.has(p.hour)) return false;
        if (dowSet && !dowSet.has(p.weekday)) return false;
        if (dtSet) {
          const struct = dayTypeMap?.get(p.ymd)?.structure ?? UNTAGGED_KEY;
          if (!dtSet.has(struct)) return false;
        }
        if (econSet) {
          const dt = dayTypeMap?.get(p.ymd);
          const ek = dt ? (dt.econHigh > 0 ? 'econHigh' : 'quiet') : UNTAGGED_KEY;
          if (!econSet.has(ek)) return false;
        }
      }

      return true;
    });
  }

  /** Closed trades only, half-open [from, to) on close time; empty accounts ⇒ all. */
  private buildWhere(query: AnalyticsQuery): Prisma.TradeWhereInput {
    const where: Prisma.TradeWhereInput = { status: 'closed' };
    if (query.accountIds?.length) where.accountId = { in: query.accountIds };
    if (query.symbolRoot) where.instrument = { symbolRoot: query.symbolRoot };
    if (query.contractSymbol) where.contractSymbol = query.contractSymbol;
    if (query.directions?.length) where.direction = { in: query.directions };
    if (query.from || query.to) {
      where.closedAtUtc = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lt: new Date(query.to) } : {}),
      };
    }
    return where;
  }

  /** Map a DB row to the engine input. `pnl` is net-when-available, or gross-only. */
  /**
   * Divisor that converts a trade's account-currency figures into the requested
   * denomination: 1 for dollars, the point value for points, point value × tick size
   * for ticks. Applied to every money field so the whole StatBlock comes out in-unit
   * (ratios like profit factor and R are divisor-invariant, so they are unaffected).
   */
  private denomFactor(row: TradeRow, denom: AnalyticsQuery['denom']): number {
    if (denom === 'points') return decToNumReq(row.instrument.pointValue) || 1;
    if (denom === 'ticks') return decToNumReq(row.instrument.pointValue) * decToNumReq(row.instrument.tickSize) || 1;
    return 1;
  }

  private toInput(row: TradeRow, net: boolean, denom: AnalyticsQuery['denom'] = 'currency'): AnalyticsTradeInput {
    const f = this.denomFactor(row, denom);
    const div = (v: number | null): number | null => (v === null ? null : v / f);
    const gross = (decToNum(row.grossPnl) ?? 0) / f;
    const pnl = net ? (div(decToNum(row.netPnl)) ?? gross) : gross;
    return {
      pnl,
      grossPnl: gross,
      qty: row.qtyTotal,
      commission: decToNumReq(row.totalCommission) / f,
      fees: decToNumReq(row.totalFees) / f,
      durationSec: row.durationSec,
      closedAtSec: Math.floor((row.closedAtUtc ?? row.openedAtUtc).getTime() / 1000),
      mfeUsd: div(decToNum(row.mfeUsd)),
      maeUsd: div(decToNum(row.maeUsd)),
      mfeEfficiency: decToNum(row.mfeEfficiency),
      bestExitUsd: div(decToNum(row.bestExitUsd)),
      postExitMfeUsd: div(decToNum(row.postExitMfeUsd)),
      postExitMaeUsd: div(decToNum(row.postExitMaeUsd)),
      initialRiskUsd: div(decToNum(row.initialRiskUsd)),
      riskSource: row.riskSource,
    };
  }

  /**
   * The group key(s) + display label for one trade under a dimension. Returns an
   * array because tag dimensions are list-valued; everything else returns one entry.
   * Time-based keys are resolved in the display timezone (DST-safe).
   */
  private dimensionKeys(
    row: TradeRow,
    dimension: BreakdownDimension,
    tz: string,
    dayTypeMap?: Map<string, DayTypeDto>,
  ): Array<{ key: string; label: string }> {
    switch (dimension) {
      case 'symbol':
        return [{ key: row.instrument.symbolRoot, label: row.instrument.symbolRoot }];
      case 'dayType': {
        // Trade → its ET close day → that day's structure. Days without a computed
        // classification (no market data) fall into an auditable "unknown" bucket.
        const ymd = localPartsInTz((row.closedAtUtc ?? row.openedAtUtc).getTime(), tz).ymd;
        const key = dayTypeMap?.get(ymd)?.structure ?? UNTAGGED_KEY;
        return [{ key, label: key }];
      }
      case 'econDay': {
        // High-impact release that day vs a quiet day; unknown when unclassified.
        const ymd = localPartsInTz((row.closedAtUtc ?? row.openedAtUtc).getTime(), tz).ymd;
        const dt = dayTypeMap?.get(ymd);
        const key = dt ? (dt.econHigh > 0 ? 'econHigh' : 'quiet') : UNTAGGED_KEY;
        return [{ key, label: key }];
      }
      case 'direction':
        return [{ key: row.direction, label: row.direction }];
      case 'account':
        return [{ key: row.account.id, label: row.account.identifier }];
      case 'durationBucket': {
        const key = durationBucketKey(row.durationSec);
        return [{ key, label: key }];
      }
      case 'exitType': {
        // Unclassified exits (no order events, e.g. pre-harvesting history) get their
        // own auditable bucket rather than polluting 'manual'.
        const key = row.exitType ?? UNTAGGED_KEY;
        return [{ key, label: key }];
      }
      case 'playbook': {
        // Per-setup stats. Untagged trades keep a visible bucket — a
        // normal, un-penalized state — so group sums still reconcile to the total.
        if (!row.playbookId || !row.playbook) return [{ key: UNTAGGED_KEY, label: UNTAGGED_KEY }];
        return [{ key: `pb:${row.playbookId}`, label: row.playbook.name }];
      }
      case 'planning': {
        // Planned vs impulsive entries (a subjective toggle). Trades the user hasn't
        // judged keep their own visible bucket, so group sums still reconcile.
        // The label (not the key) spells the unset bucket out: it's what the AI context
        // prints verbatim, and "untagged" there would read as a missing tag, not an
        // unjudged entry. The web localizes off the stable key and ignores this label.
        return row.planning
          ? [{ key: row.planning, label: row.planning }]
          : [{ key: UNTAGGED_KEY, label: 'not judged' }];
      }
      case 'confidence': {
        // Conviction at entry, 1–5 (keys '1'…'5'). Unrated trades keep their own bucket
        // so sums reconcile; the label is spelled out for the AI context, and "not rated"
        // there must never read as low conviction. The web localizes off the key.
        return row.confidence !== null
          ? [{ key: String(row.confidence), label: `confidence ${row.confidence}/5` }]
          : [{ key: UNTAGGED_KEY, label: 'not rated' }];
      }
      case 'strategyTag':
      case 'emotionTag': {
        const type = dimension === 'strategyTag' ? 'strategy' : 'emotion';
        const matched = row.tags.filter((t) => t.tag.type === type);
        return matched.length
          ? matched.map((t) => ({ key: `tag:${t.tag.id}`, label: t.tag.name }))
          : [{ key: UNTAGGED_KEY, label: UNTAGGED_KEY }];
      }
      case 'dayOfWeek':
      case 'hourOfDay':
      case 'session':
      case 'month':
      case 'week': {
        const p = localPartsInTz((row.closedAtUtc ?? row.openedAtUtc).getTime(), tz);
        switch (dimension) {
          case 'dayOfWeek':
            return [{ key: String(p.weekday), label: String(p.weekday) }];
          case 'hourOfDay':
            return [{ key: String(p.hour), label: String(p.hour) }];
          case 'session': {
            const key = sessionKey(p.hour, p.minute);
            return [{ key, label: key }];
          }
          case 'month':
            return [{ key: p.ymd.slice(0, 7), label: p.ymd.slice(0, 7) }];
          case 'week': {
            const key = weekStartYmd(p);
            return [{ key, label: key }];
          }
        }
      }
    }
    return []; // unreachable — every dimension is handled above
  }
}
