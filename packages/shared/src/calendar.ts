/**
 * Pure, dependency-free calendar math: day bounds, the month grid, and per-day
 * realized-P/L stats (incl. max run-up / run-down). Kept separate from the API so
 * the DST-sensitive and accounting-sensitive logic is unit-testable without a DB.
 */

import { round2, runUpRunDown } from './analytics';
import { zonedWallClockToUtcMs } from './time';
import type { CalendarDayStatsDto, CalendarPnlPointDto } from './dto';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Half-open UTC bounds `[fromMs, toMs)` of one calendar day in a timezone — i.e.
 * local 00:00:00 of `date` up to (not including) 00:00:00 the next day. DST-safe;
 * JS `Date` math rolls the month/year for the upper bound.
 */
export function dayBoundsUtc(date: string, timeZone: string): { fromMs: number; toMs: number } {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return {
    fromMs: zonedWallClockToUtcMs(y, m, d, 0, 0, 0, timeZone),
    toMs: zonedWallClockToUtcMs(y, m, d + 1, 0, 0, 0, timeZone),
  };
}

/**
 * The full grid of calendar dates ("YYYY-MM-DD") covering `month` ("YYYY-MM"),
 * padded to whole weeks so the UI renders complete rows. `weekStartsOn` is 0 for
 * Sunday (default) or 1 for Monday. Returns 28–42 dates. Pure calendar math at
 * UTC midnight (no timezone needed — these are date labels, not instants).
 */
export function monthGridDates(month: string, weekStartsOn = 0): string[] {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() - weekStartsOn + 7) % 7;
  const last = new Date(Date.UTC(y, m, 0)); // day 0 of next month = last day of this one
  const trail = ((weekStartsOn + 6) - last.getUTCDay() + 7) % 7;
  const total = lead + last.getUTCDate() + trail;

  const start = Date.UTC(y, m - 1, 1 - lead);
  const dates: string[] = [];
  for (let i = 0; i < total; i += 1) {
    const dt = new Date(start + i * 86_400_000); // safe: UTC midnights have no DST
    dates.push(`${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`);
  }
  return dates;
}

/** Shift a "YYYY-MM" month by `delta` months (negative goes back). */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

/** One closed trade's contribution to a day, already resolved to plain numbers. */
export interface CalendarDayTradeInput {
  /** Realized P/L driving win/loss + the curve: `netPnl ?? grossPnl`. */
  pnl: number;
  grossPnl: number;
  qty: number;
  commission: number;
  fees: number;
  /** Trade close time, UTC epoch seconds (curve ordering + x-axis). */
  closedAtSec: number;
  /**
   * Excursion in account currency, gross basis, as positive magnitudes: the best
   * unrealized profit the trade reached and the worst unrealized loss it sat through.
   * Null/omitted when market data didn't cover the trade — such trades are excluded
   * from the excursion extremes rather than counted as zero.
   */
  mfeUsd?: number | null;
  maeUsd?: number | null;
  /** Post-exit continuation MFE in account currency; null/omitted when unavailable. */
  postExitMfeUsd?: number | null;
  /**
   * The trade's R-multiple (realized P/L over its attributed initial risk); null/omitted
   * when no risk could be attributed — such trades are left out of the day's R total
   * rather than counted as 0R.
   */
  rMultiple?: number | null;
  /**
   * True when that R-multiple's denominator was MODELLED from the trade's own MAE
   * rather than measured off a real stop (`riskSource === 'estimated'`). Counted so the
   * day can say how much of its R rests on a counterfactual.
   */
  riskEstimated?: boolean;
}

export interface CalendarDayComputation {
  stats: Omit<CalendarDayStatsDto, 'currency'>;
  curve: CalendarPnlPointDto[];
}

/**
 * Aggregate a day's closed trades into stats + the cumulative realized-P/L curve.
 *
 * Max run-up = the highest the cumulative curve reaches (>= 0, measured from the
 * flat start). Max run-down = the largest peak-to-trough drawdown of that curve
 * (>= 0). Profit factor is null when there were no losing trades.
 */
export function computeCalendarDay(trades: CalendarDayTradeInput[]): CalendarDayComputation {
  const ordered = [...trades].sort((a, b) => a.closedAtSec - b.closedAtSec);

  let netPnl = 0;
  let grossPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let totalVolume = 0;
  let totalCommission = 0;
  let totalFees = 0;
  let largestWin = 0;
  let largestLoss = 0;
  let maxTradePnl: number | null = null;
  let minTradePnl: number | null = null;
  let currentStreak = 0;
  // Excursion extremes + mean over the trades that carried market data (both values are written
  // together, so one count is the coverage for both).
  let maxMfeUsd: number | null = null;
  let maxMaeUsd: number | null = null;
  let mfeSum = 0;
  let mfeCount = 0;
  let excursionTrades = 0;
  let maxPostExitMfeUsd: number | null = null;
  let postExitMfeSum = 0;
  let postExitTrades = 0;
  // The day's R total, SIZE-WEIGHTED: each trade contributes `rMultiple × qty`, not its
  // bare R. Per-trade R divides by size so trades of different size compare fairly — but
  // summing those for a day total throws away the very thing that made the day what it
  // was. A day of twenty 1-lot winners and five 6-lot losers is red in dollars and green
  // in summed R. Weighting by size makes a day total mean "units of one contract's
  // standard risk won or lost", which tracks the dollars it stands in for.
  // `ratedTrades` is its coverage.
  let netR = 0;
  let ratedTrades = 0;
  let estimatedTrades = 0;

  let cum = 0;
  const curve: CalendarPnlPointDto[] = [];

  for (const t of ordered) {
    netPnl += t.pnl;
    grossPnl += t.grossPnl;
    totalVolume += t.qty;
    totalCommission += t.commission;
    totalFees += t.fees;

    maxTradePnl = maxTradePnl === null ? t.pnl : Math.max(maxTradePnl, t.pnl);
    minTradePnl = minTradePnl === null ? t.pnl : Math.min(minTradePnl, t.pnl);

    if (t.pnl > 0) {
      wins += 1;
      grossProfit += t.pnl;
      if (t.pnl > largestWin) largestWin = t.pnl;
      currentStreak = currentStreak > 0 ? currentStreak + 1 : 1;
    } else if (t.pnl < 0) {
      losses += 1;
      grossLoss += -t.pnl;
      if (t.pnl < largestLoss) largestLoss = t.pnl;
      currentStreak = currentStreak < 0 ? currentStreak - 1 : -1;
    } else {
      currentStreak = 0;
    }

    const mfe = t.mfeUsd ?? null;
    const mae = t.maeUsd ?? null;
    if (mfe !== null || mae !== null) {
      excursionTrades += 1;
      if (mfe !== null) {
        maxMfeUsd = maxMfeUsd === null ? mfe : Math.max(maxMfeUsd, mfe);
        mfeSum += mfe;
        mfeCount += 1;
      }
      if (mae !== null) maxMaeUsd = maxMaeUsd === null ? mae : Math.max(maxMaeUsd, mae);
    }

    const postMfe = t.postExitMfeUsd ?? null;
    if (postMfe !== null) {
      postExitTrades += 1;
      postExitMfeSum += postMfe;
      maxPostExitMfeUsd = maxPostExitMfeUsd === null ? postMfe : Math.max(maxPostExitMfeUsd, postMfe);
    }

    const r = t.rMultiple ?? null;
    if (r !== null) {
      netR += r * t.qty;
      ratedTrades += 1;
      if (t.riskEstimated) estimatedTrades += 1;
    }

    cum += t.pnl;
    // Trades closing within the same second collapse into one point (last cumulative
    // value wins) — lightweight-charts requires strictly ascending times.
    const last = curve[curve.length - 1];
    if (last && last.time === t.closedAtSec) {
      last.cumulativePnl = round2(cum);
    } else {
      curve.push({ time: t.closedAtSec, cumulativePnl: round2(cum) });
    }
  }

  const { maxRunUp, maxRunDown } = runUpRunDown(ordered.map((t) => t.pnl));
  const tradeCount = ordered.length;

  return {
    stats: {
      netPnl: round2(netPnl),
      grossPnl: round2(grossPnl),
      tradeCount,
      wins,
      losses,
      winRate: tradeCount ? wins / tradeCount : 0,
      grossProfit: round2(grossProfit),
      grossLoss: round2(grossLoss),
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
      largestWin: round2(largestWin),
      largestLoss: round2(largestLoss),
      maxTradePnl: maxTradePnl === null ? null : round2(maxTradePnl),
      minTradePnl: minTradePnl === null ? null : round2(minTradePnl),
      currentStreak,
      avgWin: wins ? round2(grossProfit / wins) : 0,
      avgLoss: losses ? round2(-grossLoss / losses) : 0,
      expectancy: tradeCount ? round2(netPnl / tradeCount) : 0,
      netR: ratedTrades ? round2(netR) : null,
      ratedTrades,
      estimatedTrades,
      maxRunUp: round2(maxRunUp),
      maxRunDown: round2(maxRunDown),
      maxMfeUsd: maxMfeUsd === null ? null : round2(maxMfeUsd),
      avgMfeUsd: mfeCount > 0 ? round2(mfeSum / mfeCount) : null,
      maxMaeUsd: maxMaeUsd === null ? null : round2(maxMaeUsd),
      excursionTrades,
      maxPostExitMfeUsd: maxPostExitMfeUsd === null ? null : round2(maxPostExitMfeUsd),
      avgPostExitMfeUsd: postExitTrades > 0 ? round2(postExitMfeSum / postExitTrades) : null,
      postExitTrades,
      totalVolume,
      totalCommission: round2(totalCommission),
      totalFees: round2(totalFees),
    },
    curve,
  };
}

/** One closed trade's contribution to an account's intraday P/L peak. */
export interface AccountPeakTradeInput {
  /** Realized P/L on the basis the account's running total uses: `netPnl ?? grossPnl`. */
  pnl: number;
  /** Gross realized P/L — the basis {@link AccountPeakTradeInput.mfeUsd} is measured on. */
  grossPnl: number;
  /**
   * Peak unrealized profit the trade reached while open (gross, >= 0, account currency);
   * null when market data didn't cover the trade — see {@link AccountPeakPnl.excursionTrades}.
   */
  mfeUsd: number | null;
  /** Trade close time, UTC epoch seconds — orders the walk. */
  closedAtSec: number;
}

export interface AccountPeakPnl {
  /** The day's high-water mark with open P/L included (>= 0 — the day starts flat). */
  maxOpenPnl: number;
  /** Trades whose peak came from market data; the rest could only contribute their realized P/L. */
  excursionTrades: number;
  /** Trades walked — the coverage denominator for {@link AccountPeakPnl.excursionTrades}. */
  tradeCount: number;
}

/**
 * The highest the account's P/L ever stood during the day *including the open position* —
 * the high-water mark an intraday trailing drawdown trails. Where `maxRunUp` only sees the
 * realized curve (it moves when a trade closes), this walks the same curve but lifts each
 * trade to its peak while it was still open: a trade that ran +$200 and was closed for +$180
 * marks the day at $200, and the next trade's peak stacks on the $180 actually banked.
 *
 * Both bases are reconciled before stacking: MFE is gross, the running total is
 * net-when-available, so each trade's own commissions are charged against its peak. That
 * keeps the peak >= the realized P/L shown beside it, and matches what a prop firm's
 * balance actually touched.
 *
 * A trade without market data has no known peak, so it contributes only its realized P/L —
 * the true peak can then only be higher, never lower, which is why `excursionTrades` rides
 * along: a partial count means the number is a floor, not the answer.
 *
 * Trades are stacked in close order, which assumes one position at a time (the flat-to-flat
 * model): two positions open at once in the same account have their peaks counted one after
 * the other rather than simultaneously.
 */
export function computeMaxOpenPnl(trades: AccountPeakTradeInput[]): AccountPeakPnl {
  const ordered = [...trades].sort((a, b) => a.closedAtSec - b.closedAtSec);

  let cum = 0;
  let peak = 0;
  let excursionTrades = 0;

  for (const t of ordered) {
    // Commissions + fees the trade paid (0 when it has no commission data, which makes
    // `pnl` gross and the adjustment a no-op).
    const costs = t.grossPnl - t.pnl;
    // Floored at the realized result: a stale/coarse MFE below what the trade actually
    // banked must never drag the peak under the curve it sits on.
    const openPeak = t.mfeUsd === null ? t.pnl : Math.max(t.pnl, t.mfeUsd - costs);
    if (t.mfeUsd !== null) excursionTrades += 1;

    peak = Math.max(peak, cum + openPeak);
    cum += t.pnl;
  }

  return { maxOpenPnl: round2(peak), excursionTrades, tradeCount: ordered.length };
}
