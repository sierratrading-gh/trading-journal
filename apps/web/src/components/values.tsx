import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import type { TradeDirection, TradeStatus } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';

/** A P/L value coloured via theme tokens (never hardcoded green/red). Masked by "Hide P/L". */
export function Pnl({ value, currency }: { value: number | null; currency?: string }): JSX.Element {
  const f = useFormat();
  const { hidePnl } = usePrivacy();
  if (hidePnl) return <span className="subtle">{PNL_MASK}</span>;
  if (value === null || value === undefined) return <span className="muted">—</span>;
  const cls = value > 0 ? 'pnl-positive' : value < 0 ? 'pnl-negative' : undefined;
  return <span className={cls}>{currency ? f.currency(value, currency) : f.signed(value)}</span>;
}

/**
 * Wraps a hand-rolled P/L-derived node (MFE/MAE, commissions, run-up/run-down, ...)
 * that isn't already routed through {@link Pnl}, collapsing it to the P/L mask while
 * "Hide P/L" is on.
 */
export function MaskedPnl({ children }: { children: ReactNode }): JSX.Element {
  const { hidePnl } = usePrivacy();
  return hidePnl ? <span className="subtle">{PNL_MASK}</span> : <>{children}</>;
}

/** Format an R-multiple for the hide-P/L board (signed, one decimal); em-dash when unattributed. */
export function formatR(r: number | null | undefined): string {
  return r === null || r === undefined ? '—R' : `${r >= 0 ? '+' : ''}${r.toFixed(1)}R`;
}

/**
 * Hover text for a SIZE-WEIGHTED R total (a day, week, month or session) — what the unit
 * means, plus how much of it rests on estimated risk. Shared so every such total explains
 * itself the same way, since a total in R and a per-trade R are different quantities.
 */
export function rTotalTitle(t: TFunction, estimatedTrades: number): string {
  const base = t('calendar.cell.rHint');
  return estimatedTrades > 0 ? `${base} ${t('calendar.cell.rEstimated', { count: estimatedTrades })}` : base;
}

/**
 * A P/L figure that becomes screen-share-safe under "Hide P/L": the dollar amount is replaced
 * by an R-multiple when one is provided (`r`), so the live board — and the calendar grid —
 * stay useful with the dollars hidden. Dollar-only
 * figures with no R equivalent (run-up, account balance, ...) fall back to {@link Pnl}'s own
 * mask. Off ⇒ plain {@link Pnl}.
 */
export function CockpitPnl({
  value,
  currency,
  r,
  rEstimated,
  rTitle,
}: {
  value: number | null;
  currency?: string;
  r?: number | null;
  /**
   * True when some part of `r` rests on a MODELLED risk denominator rather than a real
   * stop. Marks the figure with `≈` so a number that leans on an estimate is never read
   * as a measured one — the same convention the trades table uses.
   */
  rEstimated?: boolean;
  /** Hover text for the R figure — what this particular total means, and its provenance. */
  rTitle?: string;
}): JSX.Element {
  const { hidePnl } = usePrivacy();
  if (hidePnl && r !== undefined) {
    if (r === null) return <span className="subtle">{PNL_MASK}</span>;
    return (
      <span className={r >= 0 ? 'pnl-positive' : 'pnl-negative'} title={rTitle}>
        {formatR(r)}
        {rEstimated && <span className="subtle">≈</span>}
      </span>
    );
  }
  return <Pnl value={value} currency={currency} />;
}

export function DirectionBadge({ direction }: { direction: TradeDirection }): JSX.Element {
  const { t } = useTranslation();
  return <span className={`badge badge-${direction}`}>{t(`direction.${direction}`)}</span>;
}

export function StatusBadge({ status }: { status: TradeStatus }): JSX.Element {
  const { t } = useTranslation();
  return <span className="badge badge-status">{t(`status.${status}`)}</span>;
}

/** A live/open-position pill for trades still in progress, e.g. "● OPEN +1". */
export function OpenBadge({ openQty }: { openQty: number }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <span className="badge badge-live" title={t('trades.liveHint')}>
      ● {t('status.open')} {f.signed(openQty)}
    </span>
  );
}

export function Dash(): JSX.Element {
  return <span className="muted">—</span>;
}
