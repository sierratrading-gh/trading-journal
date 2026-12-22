import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BREAKDOWN_DIMENSIONS,
  type AnalyticsQuery,
  type BreakdownDimension,
  type CrossMatrixCell,
} from '@trading-journal/shared';
import { useCrossMatrix } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { EmptyState, LoadingState } from './states';

type MatrixMetric = 'netPnl' | 'expectancy' | 'winRate' | 'profitFactor' | 'avgR';

const MIN_TRADE_OPTIONS = [1, 3, 5, 10] as const;

export interface CrossAnalysisMatrixCardProps {
  query: AnalyticsQuery;
  currency?: string | null;
  denom?: AnalyticsQuery['denom'];
}

function metricValue(cell: CrossMatrixCell, metric: MatrixMetric): number | null {
  switch (metric) {
    case 'netPnl':
      return cell.netPnl;
    case 'expectancy':
      return cell.expectancy;
    case 'winRate':
      return cell.winRate;
    case 'profitFactor':
      return cell.profitFactor;
    case 'avgR':
      return cell.avgR;
  }
}

function isPositiveMetric(val: number, metric: MatrixMetric): boolean {
  if (metric === 'winRate') return val >= 0.5;
  if (metric === 'profitFactor') return val >= 1.0;
  return val >= 0;
}

export function CrossAnalysisMatrixCard({
  query,
  currency,
  denom = 'currency',
}: CrossAnalysisMatrixCardProps): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();

  const [rowDim, setRowDim] = useState<BreakdownDimension>('playbook');
  const [colDim, setColDim] = useState<BreakdownDimension>('dayType');
  const [metric, setMetric] = useState<MatrixMetric>('expectancy');
  const [minTrades, setMinTrades] = useState<number>(3);

  const effectiveMetric: MatrixMetric =
    hidePnl && (metric === 'netPnl' || metric === 'expectancy') ? 'avgR' : metric;

  const matrix = useCrossMatrix(rowDim, colDim, query);

  const cellMap = useMemo(() => {
    const map = new Map<string, CrossMatrixCell>();
    for (const c of matrix.data?.cells ?? []) {
      map.set(`${c.rowKey}\u0000${c.colKey}`, c);
    }
    return map;
  }, [matrix.data]);

  const maxAbs = useMemo(() => {
    let m = 0;
    for (const c of matrix.data?.cells ?? []) {
      if (c.tradeCount < minTrades) continue;
      const v = metricValue(c, effectiveMetric);
      if (v === null) continue;
      const centered =
        effectiveMetric === 'winRate'
          ? Math.abs(v - 0.5)
          : effectiveMetric === 'profitFactor'
            ? Math.abs(Math.min(v, 5) - 1)
            : Math.abs(v);
      if (centered > m) m = centered;
    }
    return m || 1;
  }, [matrix.data, effectiveMetric, minTrades]);

  const formatMetric = (val: number | null): string => {
    if (val === null) return '—';
    if (effectiveMetric === 'winRate') return f.percent(val);
    if (effectiveMetric === 'profitFactor') return f.number(val, 2);
    if (effectiveMetric === 'avgR') return `${val >= 0 ? '+' : ''}${f.number(val, 2)}R`;
    if (denom === 'points') return `${val >= 0 ? '+' : ''}${f.number(val, 2)} pts`;
    if (denom === 'ticks') return `${val >= 0 ? '+' : ''}${f.number(val, 1)} t`;
    return f.currency(val, currency ?? 'USD');
  };

  const cellBg = (val: number | null): string | undefined => {
    if (val === null) return undefined;
    const centered =
      effectiveMetric === 'winRate'
        ? Math.abs(val - 0.5)
        : effectiveMetric === 'profitFactor'
          ? Math.abs(Math.min(val, 5) - 1)
          : Math.abs(val);
    const pct = Math.round(Math.min(0.42, 0.08 + (centered / maxAbs) * 0.34) * 100);
    const pos = isPositiveMetric(val, effectiveMetric);
    const token = pos ? 'var(--color-pnl-positive)' : 'var(--color-pnl-negative)';
    return `color-mix(in srgb, ${token} ${pct}%, transparent)`;
  };

  const labelFor = (dim: BreakdownDimension, key: string, fallback: string): string => {
    if (key === '__untagged__') return t('common.untagged', { defaultValue: 'Untagged' });
    if (dim === 'dayOfWeek') {
      return t(`reports.dow.${key}`, { defaultValue: fallback });
    }
    if (dim === 'hourOfDay') return `${key.padStart(2, '0')}:00`;
    return fallback;
  };

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <h2>{t('reports.crossMatrix.title')}</h2>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="row" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <select
            className="input"
            aria-label={t('reports.crossMatrix.rows')}
            value={rowDim}
            onChange={(e) => {
              const next = e.target.value as BreakdownDimension;
              setRowDim(next);
              if (next === colDim) {
                const alt = BREAKDOWN_DIMENSIONS.find((d) => d !== next) ?? 'hourOfDay';
                setColDim(alt);
              }
            }}
          >
            {BREAKDOWN_DIMENSIONS.map((d) => (
              <option key={d} value={d}>
                {t(`reports.dim.${d}`, { defaultValue: d })}
              </option>
            ))}
          </select>
          <span className="subtle">×</span>
          <select
            className="input"
            aria-label={t('reports.crossMatrix.cols')}
            value={colDim}
            onChange={(e) => {
              const next = e.target.value as BreakdownDimension;
              setColDim(next);
              if (next === rowDim) {
                const alt = BREAKDOWN_DIMENSIONS.find((d) => d !== next) ?? 'symbol';
                setRowDim(alt);
              }
            }}
          >
            {BREAKDOWN_DIMENSIONS.map((d) => (
              <option key={d} value={d}>
                {t(`reports.dim.${d}`, { defaultValue: d })}
              </option>
            ))}
          </select>
          <select
            className="input"
            aria-label={t('reports.crossMatrix.metric')}
            value={effectiveMetric}
            onChange={(e) => setMetric(e.target.value as MatrixMetric)}
          >
            {!hidePnl && <option value="expectancy">{t('reports.crossMatrix.metric.expectancy')}</option>}
            {!hidePnl && <option value="netPnl">{t('reports.crossMatrix.metric.netPnl')}</option>}
            <option value="winRate">{t('reports.crossMatrix.metric.winRate')}</option>
            <option value="profitFactor">{t('reports.crossMatrix.metric.profitFactor')}</option>
            <option value="avgR">{t('reports.crossMatrix.metric.avgR')}</option>
          </select>
          <select
            className="input"
            aria-label={t('reports.crossMatrix.minTrades')}
            value={String(minTrades)}
            onChange={(e) => setMinTrades(Number(e.target.value))}
          >
            {MIN_TRADE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                ≥ {n} {t('reports.crossMatrix.tradesShort')}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="card-body">
        {matrix.isLoading ? (
          <LoadingState />
        ) : !matrix.data || matrix.data.rows.length === 0 || matrix.data.cols.length === 0 ? (
          <EmptyState message={t('reports.crossMatrix.empty')} />
        ) : (
          <div className="table-wrap" style={{ overflowX: 'auto' }}>
            <table className="data">
              <thead>
                <tr>
                  <th>{t(`reports.dim.${rowDim}`, { defaultValue: rowDim })}</th>
                  {matrix.data.cols.map((col) => (
                    <th key={col.key} className="num" style={{ whiteSpace: 'nowrap' }}>
                      {labelFor(colDim, col.key, col.label)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.data.rows.map((row) => (
                  <tr key={row.key}>
                    <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>
                      {labelFor(rowDim, row.key, row.label)}{' '}
                      <span className="subtle" style={{ fontSize: '0.78rem' }}>
                        ({row.tradeCount})
                      </span>
                    </td>
                    {matrix.data!.cols.map((col) => {
                      const cell = cellMap.get(`${row.key}\u0000${col.key}`);
                      if (!cell || cell.tradeCount < minTrades) {
                        return (
                          <td key={col.key} className="num subtle" style={{ opacity: 0.45 }}>
                            {cell ? `n=${cell.tradeCount}` : '—'}
                          </td>
                        );
                      }
                      const val = metricValue(cell, effectiveMetric);
                      return (
                        <td
                          key={col.key}
                          className="num"
                          style={{
                            background: cellBg(val),
                            whiteSpace: 'nowrap',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                          title={`n=${cell.tradeCount} · WR ${f.percent(cell.winRate)}`}
                        >
                          <div>{formatMetric(val)}</div>
                          <div className="subtle" style={{ fontSize: '0.72rem' }}>
                            n={cell.tradeCount}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
