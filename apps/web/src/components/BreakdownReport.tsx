import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AnalyticsQuery, BreakdownDimension, GroupStat } from '@trading-journal/shared';
import { useAnalyticsBreakdown } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { usePrivacy } from '../state/PrivacyContext';
import { useFormat } from '../hooks/useFormat';
import { MaskedPnl, Pnl } from './values';
import { LoadingState, ErrorState, EmptyState } from './states';
import { downloadCsv } from '../utils/csv';
import { groupLabelFor } from './breakdownLabels';
import styles from './BreakdownReport.module.css';

type SortBy = 'natural' | 'netPnl' | 'tradeCount' | 'winRate' | 'profitFactor' | 'expectancy' | 'avgWin' | 'avgLoss';

/** Fixed display order for the categorical, non-numeric dimensions. */
const SESSION_ORDER = ['premarket', 'rth', 'overnight'];
const DURATION_ORDER = ['lt1m', '1to5m', '5to30m', '30mto2h', 'gt2h', 'unknown'];
const DAY_TYPE_ORDER = ['trend', 'range', 'chop', '__untagged__'];
const ECON_DAY_ORDER = ['econHigh', 'quiet', '__untagged__'];
const CONFIDENCE_ORDER = ['5', '4', '3', '2', '1', '__untagged__'];

/** A metric column's value (null = "not applicable", always sorted last). */
function metric(g: GroupStat, key: SortBy): number | null {
  switch (key) {
    case 'netPnl':
      return g.stats.netPnl;
    case 'tradeCount':
      return g.stats.tradeCount;
    case 'winRate':
      return g.stats.winRate;
    case 'profitFactor':
      return g.stats.profitFactor;
    case 'expectancy':
      return g.stats.expectancy;
    case 'avgWin':
      return g.stats.avgWin;
    case 'avgLoss':
      return g.stats.avgLoss;
    default:
      return null;
  }
}

/**
 * One report breakdown: a sortable stat table with a net-P/L data bar per group,
 * reused for every dimension. Group keys are stable; labels are localized here
 * (weekday/hour/session/duration/direction translated, symbol/account/tag verbatim).
 */
export function BreakdownReport({
  dimension,
  query,
  currency,
}: {
  dimension: BreakdownDimension;
  query: AnalyticsQuery;
  currency?: string;
}): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const { maskAccount } = usePrivacy();
  const f = useFormat();
  const breakdown = useAnalyticsBreakdown(dimension, query);
  const [sortBy, setSortBy] = useState<SortBy>('natural');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const isTag = dimension === 'strategyTag' || dimension === 'emotionTag';
  const groups = breakdown.data?.groups ?? [];
  const cur = currency ?? breakdown.data?.currency ?? undefined;
  // P/L denomination (§4.8): honor the report's dollars/points/ticks choice (the backend
  // already denominates the group stats; format them to match).
  const denom = query.denom ?? 'currency';
  const DPnl = ({ value }: { value: number | null }): JSX.Element =>
    denom === 'currency' ? (
      <Pnl value={value} currency={cur} />
    ) : (
      <MaskedPnl>
        <span className={value != null && value >= 0 ? 'pnl-positive' : value != null ? 'pnl-negative' : undefined}>
          {value === null ? '—' : `${f.number(value, denom === 'ticks' ? 1 : 2)} ${t(`reports.unit.${denom}`)}`}
        </span>
      </MaskedPnl>
    );
  const maxAbs = Math.max(1, ...groups.map((g) => Math.abs(g.stats.netPnl)));

  const groupLabel = (g: GroupStat): string => groupLabelFor(dimension, g, t, settings.locale);

  /** Default ordering per dimension: chronological/natural for time dims, best-P/L first otherwise. */
  const naturalCompare = (a: GroupStat, b: GroupStat): number => {
    switch (dimension) {
      case 'dayOfWeek':
      case 'hourOfDay':
        return Number(a.key) - Number(b.key);
      case 'session':
        return SESSION_ORDER.indexOf(a.key) - SESSION_ORDER.indexOf(b.key);
      case 'durationBucket':
        return DURATION_ORDER.indexOf(a.key) - DURATION_ORDER.indexOf(b.key);
      case 'dayType':
        return DAY_TYPE_ORDER.indexOf(a.key) - DAY_TYPE_ORDER.indexOf(b.key);
      case 'econDay':
        return ECON_DAY_ORDER.indexOf(a.key) - ECON_DAY_ORDER.indexOf(b.key);
      case 'confidence':
        return CONFIDENCE_ORDER.indexOf(a.key) - CONFIDENCE_ORDER.indexOf(b.key);
      case 'month':
      case 'week':
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0; // ISO strings sort chronologically
      default:
        return b.stats.netPnl - a.stats.netPnl;
    }
  };

  const sorted = useMemo(() => {
    const rows = [...groups];
    rows.sort((a, b) => {
      if (sortBy === 'natural') return naturalCompare(a, b);
      const va = metric(a, sortBy);
      const vb = metric(b, sortBy);
      if (va === null) return 1;
      if (vb === null) return -1;
      return sortDir === 'asc' ? va - vb : vb - va;
    });
    return rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, sortBy, sortDir, dimension]);

  const toggle = (key: SortBy) => {
    if (key === sortBy) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(key);
      setSortDir(key === 'natural' ? 'asc' : 'desc');
    }
  };

  const exportCsv = () => {
    const headers = [
      t(`reports.dim.${dimension}`),
      t('reports.col.netPnl'),
      t(query.unit === 'decision' ? 'reports.unit.decisions' : 'reports.col.trades'),
      t('reports.col.winRate'),
      t('reports.col.profitFactor'),
      t('reports.col.expectancy'),
      t('reports.col.avgWin'),
      t('reports.col.avgLoss'),
    ];
    const rows = sorted.map((g) => [
      groupLabel(g),
      g.stats.netPnl,
      g.stats.tradeCount,
      g.stats.winRate,
      g.stats.profitFactor ?? '',
      g.stats.expectancy,
      g.stats.avgWin,
      g.stats.avgLoss,
    ]);
    downloadCsv(`report-${dimension}`, headers, rows);
  };

  if (breakdown.isLoading) return <LoadingState />;
  if (breakdown.isError) return <ErrorState onRetry={() => void breakdown.refetch()} />;
  if (groups.length === 0) return <EmptyState message={t('reports.empty')} />;

  const sortHeader = (key: SortBy, text: string) => (
    <th className="sortable num" onClick={() => toggle(key)}>
      {text}
      {sortBy === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
    </th>
  );

  return (
    <div className="stack">
      {isTag && <p className="subtle">{t('reports.breakdown.tagNote')}</p>}
      <div className="row">
        <div className="spacer" style={{ flex: 1 }} />
        <button className="btn btn-sm" onClick={exportCsv}>
          {t('reports.export.csv')}
        </button>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th className="sortable" onClick={() => toggle('natural')}>
                {t(`reports.dim.${dimension}`)}
              </th>
              {sortHeader('netPnl', t('reports.col.netPnl'))}
              {sortHeader('tradeCount', t(query.unit === 'decision' ? 'reports.unit.decisions' : 'reports.col.trades'))}
              {sortHeader('winRate', t('reports.col.winRate'))}
              {sortHeader('profitFactor', t('reports.col.profitFactor'))}
              {sortHeader('expectancy', t('reports.col.expectancy'))}
              {sortHeader('avgWin', t('reports.col.avgWin'))}
              {sortHeader('avgLoss', t('reports.col.avgLoss'))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((g) => {
              const pct = (Math.abs(g.stats.netPnl) / maxAbs) * 100;
              const barColor = g.stats.netPnl >= 0 ? 'var(--color-pnl-positive)' : 'var(--color-pnl-negative)';
              return (
                <tr key={g.key}>
                  {/* Mask account names on screen (privacy); the CSV export keeps the real label. */}
                  <td>{dimension === 'account' ? maskAccount(groupLabel(g)) : groupLabel(g)}</td>
                  <td className="num">
                    <div className={styles.bdCell}>
                      <DPnl value={g.stats.netPnl} />
                      <span className={styles.bdBar} style={{ width: `${pct}%`, background: barColor }} />
                    </div>
                  </td>
                  <td className="num">{g.stats.tradeCount}</td>
                  <td className="num">{f.percent(g.stats.winRate)}</td>
                  <td className="num">{g.stats.profitFactor !== null ? f.number(g.stats.profitFactor, 2) : '—'}</td>
                  <td className="num">
                    <DPnl value={g.stats.expectancy} />
                  </td>
                  <td className="num">
                    <DPnl value={g.stats.avgWin} />
                  </td>
                  <td className="num">
                    <DPnl value={g.stats.avgLoss} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
