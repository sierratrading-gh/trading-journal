import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { aggregateBars, effectiveChartIntervalSeconds, type CockpitTradeDto } from '@trading-journal/shared';
import { useTrade } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { cx } from '../utils/cx';
import { CockpitPnl, Dash } from './values';
import { TradeChart } from './TradeChart';
import { chartEmptyMessage } from './chartEmpty';
import { ErrorState, LoadingState } from './states';
import styles from './TradePickCard.module.css';

/**
 * One selectable trade in the close wizard's best/worst pickers. The collapsed row is the
 * summary the trader scans — symbol, side, time, P/L, and the execution-quality figures the
 * ranking sorts on. Expanding it drops the annotated chart in place, so "which one was
 * that?" is answered without leaving the wizard; the trade detail page is still one click
 * away in a new tab, for when the answer needs the full view.
 *
 * Selection and expansion are deliberately separate controls: opening a card to look at it
 * must never nominate it by accident. The chart is only fetched once a card is actually
 * expanded (the detail payload carries bars, so it is far too heavy to prefetch per row).
 */
export function TradePickCard({
  trade,
  selected,
  onToggle,
  tone,
  hint,
  disabled,
}: {
  trade: CockpitTradeDto;
  selected: boolean;
  onToggle: () => void;
  /** Which ritual this card belongs to — drives the marker glyph and selected accent. */
  tone: 'best' | 'worst';
  /** A short badge for the top-ranked row ("best executed" / "worst executed"). */
  hint?: string;
  disabled?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const [expanded, setExpanded] = useState(false);
  const pnl = trade.netPnl ?? trade.grossPnl ?? 0;
  const glyph = tone === 'best' ? (selected ? '★' : '☆') : selected ? '◆' : '◇';

  return (
    <div
      className={cx(
        styles.card,
        selected && (tone === 'best' ? styles.cardOnBest : styles.cardOnWorst),
      )}
    >
      <div className={styles.row}>
        <button
          type="button"
          className={styles.pick}
          onClick={onToggle}
          aria-pressed={selected}
          disabled={disabled}
        >
          <span aria-hidden>{glyph}</span>
          <strong>{trade.symbolRoot}</strong>
          <span className="subtle">{t(`direction.${trade.direction}`)}</span>
          {trade.closedAtUtc && <span className="subtle">{f.time(trade.closedAtUtc)}</span>}
          {hint && <span className={styles.hint}>{hint}</span>}
          <span className="spacer" style={{ flex: 1 }} />
          <CockpitPnl value={pnl} currency={trade.currency} r={trade.rMultiple} />
        </button>

        {/* Outside the pick button — a nested button/link would be invalid HTML and would
            make every "let me look at this" click nominate the trade. */}
        <button
          type="button"
          className={cx('btn', 'btn-sm', styles.expand)}
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-label={t(expanded ? 'cockpit.pickCard.collapse' : 'cockpit.pickCard.expand')}
          title={t(expanded ? 'cockpit.pickCard.collapse' : 'cockpit.pickCard.expand')}
        >
          <span aria-hidden>{expanded ? '▾' : '▸'}</span>
        </button>
        <Link
          to={`/trades/${trade.id}`}
          target="_blank"
          rel="noopener noreferrer"
          className={cx('btn', 'btn-sm', styles.open)}
          title={t('cockpit.pickCard.openTrade')}
        >
          {t('cockpit.pickCard.openTrade')} ↗
        </Link>
      </div>

      <div className={styles.metrics}>
        <ExcursionMetrics trade={trade} />
      </div>

      {expanded && <TradePickChart trade={trade} />}
    </div>
  );
}

/**
 * The execution-quality figures the ranking sorts on, shown on every card so the order is
 * legible rather than magic. Rendered as em-dashes when the trade has no market data — a
 * normal state (unfetched bars), never a fault.
 */
function ExcursionMetrics({ trade }: { trade: CockpitTradeDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <>
      <span className={styles.metric}>
        <span className="subtle">{t('cockpit.pickCard.mfe')}</span>
        {/* No `r` equivalent for an excursion figure, so these fall back to the plain
            P/L mask under "Hide P/L" — the same treatment the session's MFE/MAE stats get. */}
        {trade.mfeUsd != null ? <CockpitPnl value={trade.mfeUsd} currency={trade.currency} /> : <Dash />}
      </span>
      <span className={styles.metric}>
        <span className="subtle">{t('cockpit.pickCard.mae')}</span>
        {/* Stored positive; shown as the drawdown it was. */}
        {trade.maeUsd != null ? <CockpitPnl value={-trade.maeUsd} currency={trade.currency} /> : <Dash />}
      </span>
      <span className={styles.metric}>
        <span className="subtle">{t('cockpit.pickCard.efficiency')}</span>
        {/* A capture FRACTION reveals nothing about account size, so it stays visible. */}
        {trade.mfeEfficiency != null ? f.percent(trade.mfeEfficiency) : <Dash />}
      </span>
    </>
  );
}

/**
 * The expanded body: the trade's own bars with its executions marked. Fetched on demand
 * via the shared trade-detail query, so opening the same trade here and on its detail page
 * costs one request between them.
 */
function TradePickChart({ trade }: { trade: CockpitTradeDto }): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const detail = useTrade(trade.id);
  const intervalSec = effectiveChartIntervalSeconds(settings.chartInterval, detail.data?.marketData.resolution);
  const bars = useMemo(
    () => aggregateBars(detail.data?.marketData.bars ?? [], intervalSec),
    [detail.data?.marketData.bars, intervalSec],
  );

  if (detail.isLoading) return <div className={styles.chart}><LoadingState /></div>;
  if (detail.isError || !detail.data) {
    return <div className={styles.chart}><ErrorState onRetry={() => void detail.refetch()} /></div>;
  }

  const { marketData, stats } = detail.data;
  return (
    <div className={styles.chart}>
      {bars.length > 0 ? (
        <TradeChart
          bars={bars}
          markers={detail.data.markers}
          tradeWindow={marketData.tradeWindow}
          sessionWindow={marketData.sessionWindow}
          view="trade"
          tickSize={stats.tickSize}
          intervalSec={intervalSec}
          theme={settings.theme}
          locale={settings.locale}
          timeZone={settings.displayTimezone}
          chartColors={settings.chartColors}
        />
      ) : (
        <div className={styles.chartEmpty}>{chartEmptyMessage(marketData.status, t)}</div>
      )}
    </div>
  );
}
