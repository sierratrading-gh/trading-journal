import { Prisma } from '@prisma/client';
import {
  computeMaxOpenPnl,
  type AccountDayStateDto,
  type AccountPeakTradeInput,
} from '@trading-journal/shared';
import { decToNum } from './decimal';

/**
 * The trade columns an account's day state needs — a structural subset of what both the
 * Cockpit feed and the Calendar day query already load, so neither has to widen its select.
 */
export interface AccountDayTradeRow {
  accountId: string;
  netPnl: Prisma.Decimal | null;
  grossPnl: Prisma.Decimal | null;
  mfeUsd: Prisma.Decimal | null;
  openedAtUtc: Date;
  closedAtUtc: Date | null;
}

/** The account columns it needs; the effective stop is resolved by the caller. */
export interface AccountDayAccountRow {
  id: string;
  identifier: string;
}

/** Round money to whole cents, killing float-summation noise. */
function r2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Per-account P/L state for one day/session window: realized P/L, the peak that P/L reached
 * with the open position counted, and the daily-stop lockout — the mini-card the Cockpit rail
 * and the Calendar day view both render. Built here (not per-surface) so the live session and
 * the after-the-fact review can never report different numbers for the same day.
 *
 * Only accounts that closed a trade in the window are returned, plus any in `alsoInclude`
 * (the Cockpit adds accounts holding a live position but no close yet). Worst realized P/L
 * first — the most at-risk account leads.
 */
export function buildAccountDayStates(
  accounts: readonly AccountDayAccountRow[],
  closed: readonly AccountDayTradeRow[],
  /** Effective daily loss stop per account id (override ?? global default); missing ⇒ none. */
  stopByAccount: ReadonlyMap<string, number | null>,
  alsoInclude: ReadonlySet<string> = new Set(),
): AccountDayStateDto[] {
  const byAccount = new Map<string, AccountPeakTradeInput[]>();
  for (const t of closed) {
    const pnl = decToNum(t.netPnl) ?? decToNum(t.grossPnl) ?? 0;
    const input: AccountPeakTradeInput = {
      pnl,
      // Gross is the basis MFE is measured on; absent commission data makes the two equal.
      grossPnl: decToNum(t.grossPnl) ?? pnl,
      mfeUsd: decToNum(t.mfeUsd),
      closedAtSec: Math.floor((t.closedAtUtc ?? t.openedAtUtc).getTime() / 1000),
    };
    const list = byAccount.get(t.accountId);
    if (list) list.push(input);
    else byAccount.set(t.accountId, [input]);
  }

  return accounts
    .filter((a) => byAccount.has(a.id) || alsoInclude.has(a.id))
    .map((a) => {
      const trades = byAccount.get(a.id) ?? [];
      const peak = computeMaxOpenPnl(trades);
      const realizedPnl = r2(trades.reduce((sum, t) => sum + t.pnl, 0));
      const stop = stopByAccount.get(a.id) ?? null;
      return {
        accountId: a.id,
        identifier: a.identifier,
        realizedPnl,
        maxOpenPnl: peak.maxOpenPnl,
        excursionTrades: peak.excursionTrades,
        closedTrades: peak.tradeCount,
        dailyMaxLossUsd: stop,
        // A positive stop magnitude; locked out once the loss reaches it.
        lockedOut: stop != null && stop > 0 && realizedPnl <= -stop,
      };
    })
    .sort((a, b) => a.realizedPnl - b.realizedPnl);
}
