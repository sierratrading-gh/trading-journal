import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BREAKDOWN_DIMENSIONS, type AnalyticsQuery, type BreakdownDimension, type StatBlock } from '@trading-journal/shared';
import { useAnalyticsBreakdown } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { SelectMenu } from './SelectMenu';
import { EmptyState, LoadingState } from './states';
import { InfoTip } from './InfoTip';
import { groupLabelFor } from './breakdownLabels';
import styles from './CohortCompareCard.module.css';

type Denom = NonNullable<AnalyticsQuery['denom']>;

/** One comparable row. `higherBetter` drives delta coloring; undefined ⇒ neutral. */
interface Metric {
  key: string;
  label: string;
  get: (s: StatBlock) => number | null;
  kind: 'money' | 'pct' | 'num' | 'int' | 'dur';
  higherBetter?: boolean;
}

const METRICS: Omit<Metric, 'label'>[] = [
  { key: 'netPnl', get: (s) => s.netPnl, kind: 'money', higherBetter: true },
  { key: 'tradeCount', get: (s) => s.tradeCount, kind: 'int' },
  { key: 'winRate', get: (s) => s.winRate, kind: 'pct', higherBetter: true },
  { key: 'expectancy', get: (s) => s.expectancy, kind: 'money', higherBetter: true },
  { key: 'profitFactor', get: (s) => s.profitFactor, kind: 'num', higherBetter: true },
  { key: 'payoffRatio', get: (s) => s.payoffRatio, kind: 'num', higherBetter: true },
  { key: 'avgWin', get: (s) => s.avgWin, kind: 'money', higherBetter: true },
  { key: 'avgLoss', get: (s) => s.avgLoss, kind: 'money' },
  { key: 'maxLossStreak', get: (s) => s.maxLossStreak, kind: 'int' },
  { key: 'avgHold', get: (s) => s.avgDurationSec, kind: 'dur' },
];

/**
 * Cohort A-vs-B compare: pick a dimension and two of its groups, and see their
 * scorecards side by side with per-metric deltas. Reuses the breakdown endpoint (each group
 * already carries a full StatBlock), so it honors the same filters, unit and P/L denomination.
 */
export function CohortCompareCard({
  query,
  currency,
  denom,
}: {
  query: AnalyticsQuery;
  currency?: string;
  denom: Denom;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const { hidePnl } = usePrivacy();
  const cur = currency ?? 'USD';
  const [dimension, setDimension] = useState<BreakdownDimension>('dayOfWeek');
  const breakdown = useAnalyticsBreakdown(dimension, query);
  const groups = useMemo(() => breakdown.data?.groups ?? [], [breakdown.data]);

  const [aKey, setAKey] = useState<string | null>(null);
  const [bKey, setBKey] = useState<string | null>(null);
  // Seed / repair the A,B selection whenever the group set changes (dimension or filter change).
  useEffect(() => {
    const keys = groups.map((g) => g.key);
    setAKey((prev) => (prev && keys.includes(prev) ? prev : (keys[0] ?? null)));
    setBKey((prev) => (prev && keys.includes(prev) ? prev : (keys[1] ?? keys[0] ?? null)));
  }, [groups]);

  const dimOptions = BREAKDOWN_DIMENSIONS.map((d) => ({ value: d, label: t(`reports.dim.${d}`) }));
  const labelFor = (g: { key: string; label: string }): string => groupLabelFor(dimension, g, t, settings.locale);
  const groupOptions = groups.map((g) => ({ value: g.key, label: labelFor(g) }));
  const a = groups.find((g) => g.key === aKey) ?? null;
  const b = groups.find((g) => g.key === bKey) ?? null;

  const money = (v: number): string =>
    denom === 'currency' ? f.currency(v, cur) : `${f.number(v === 0 ? 0 : v, denom === 'ticks' ? 1 : 2)} ${t(`reports.unit.${denom}`)}`;
  const fmt = (kind: Metric['kind'], v: number | null): string => {
    if (v === null) return '—';
    if (kind === 'money') return hidePnl ? PNL_MASK : money(v);
    if (kind === 'pct') return f.percent(v);
    if (kind === 'int') return String(v);
    if (kind === 'dur') return f.duration(v);
    return f.number(v, 2);
  };
  const fmtDelta = (kind: Metric['kind'], av: number | null, bv: number | null): string => {
    if (av === null || bv === null) return '—';
    const d = av - bv;
    const sign = d > 0 ? '+' : d < 0 ? '−' : '';
    const mag = Math.abs(d);
    // money(): f.currency signs positives with its own '+', so strip that before re-signing;
    // the points/ticks branch (f.number) has no built-in sign to strip.
    if (kind === 'money') return hidePnl ? PNL_MASK : `${sign}${money(mag).replace(/^\+/, '')}`;
    if (kind === 'pct') return `${sign}${f.percent(mag)}`;
    if (kind === 'dur') return `${sign}${f.duration(mag)}`;
    if (kind === 'int') return `${sign}${mag}`;
    return `${sign}${f.number(mag, 2)}`;
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reports.compare.title')} <InfoTip k="info.reports.compare" /></h2>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="field field-inline">
          <label>{t('reports.breakdown.dimension')}</label>
          <SelectMenu
            value={dimension}
            options={dimOptions}
            onChange={(v) => setDimension(v as BreakdownDimension)}
            ariaLabel={t('reports.breakdown.dimension')}
          />
        </div>
      </div>
      <div className="card-body">
        {breakdown.isLoading ? (
          <LoadingState />
        ) : groups.length < 2 ? (
          <EmptyState message={t('reports.compare.tooFew')} />
        ) : (
          <>
            <div className={styles.pickers}>
              <div className="field field-inline">
                <label>{t('reports.compare.a')}</label>
                <SelectMenu value={aKey ?? ''} options={groupOptions} onChange={setAKey} ariaLabel={t('reports.compare.a')} />
              </div>
              <span className={styles.vs}>{t('reports.compare.vs')}</span>
              <div className="field field-inline">
                <label>{t('reports.compare.b')}</label>
                <SelectMenu value={bKey ?? ''} options={groupOptions} onChange={setBKey} ariaLabel={t('reports.compare.b')} />
              </div>
            </div>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('reports.compare.metric')}</th>
                    <th className="num">{a ? labelFor(a) : t('reports.compare.a')}</th>
                    <th className="num">{b ? labelFor(b) : t('reports.compare.b')}</th>
                    <th className="num">{t('reports.compare.delta')}</th>
                  </tr>
                </thead>
                <tbody>
                  {a &&
                    b &&
                    METRICS.map((m) => {
                      const av = m.get(a.stats);
                      const bv = m.get(b.stats);
                      const d = av !== null && bv !== null ? av - bv : null;
                      const deltaCls =
                        m.higherBetter && d !== null && d !== 0 ? (d > 0 ? 'pnl-positive' : 'pnl-negative') : undefined;
                      return (
                        <tr key={m.key}>
                          <td>{t(`reports.compare.m.${m.key}`)}</td>
                          <td className="num">{fmt(m.kind, av)}</td>
                          <td className="num">{fmt(m.kind, bv)}</td>
                          <td className="num">
                            <span className={deltaCls}>{fmtDelta(m.kind, av, bv)}</span>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
