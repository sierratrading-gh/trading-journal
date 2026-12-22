import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AnalyticsQuery } from '@trading-journal/shared';
import { useRollingTrends } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { EmptyState, LoadingState } from './states';

type TrendMetric = 'winRate' | 'expectancy' | 'profitFactor';

const WINDOWS = [10, 20, 30, 50] as const;
const W = 680;
const H = 220;
const PAD = { top: 16, right: 20, bottom: 28, left: 60 };

export interface RollingTrendsCardProps {
  query: AnalyticsQuery;
  currency?: string | null;
  denom?: AnalyticsQuery['denom'];
}

export function RollingTrendsCard({
  query,
  currency,
  denom = 'currency',
}: RollingTrendsCardProps): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();

  const [windowSize, setWindowSize] = useState<number>(20);
  const [metric, setMetric] = useState<TrendMetric>('winRate');
  const effectiveMetric: TrendMetric = hidePnl && metric === 'expectancy' ? 'winRate' : metric;

  const trends = useRollingTrends(query, windowSize);

  const series = useMemo(() => {
    const pts = trends.data?.points ?? [];
    const values: Array<{ index: number; val: number }> = [];
    for (const p of pts) {
      const v =
        effectiveMetric === 'winRate'
          ? p.winRate
          : effectiveMetric === 'expectancy'
            ? p.expectancy
            : p.profitFactor;
      if (v !== null && Number.isFinite(v)) values.push({ index: p.index, val: v });
    }
    return values;
  }, [trends.data, effectiveMetric]);

  const baseline =
    effectiveMetric === 'winRate'
      ? (trends.data?.baselineWinRate ?? null)
      : effectiveMetric === 'expectancy'
        ? (trends.data?.baselineExpectancy ?? null)
        : (trends.data?.baselineProfitFactor ?? null);

  const { minY, maxY, pathD, baseY } = useMemo(() => {
    if (series.length === 0) return { minY: 0, maxY: 1, pathD: '', baseY: null as number | null };
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of series) {
      if (p.val < lo) lo = p.val;
      if (p.val > hi) hi = p.val;
    }
    if (baseline !== null) {
      lo = Math.min(lo, baseline);
      hi = Math.max(hi, baseline);
    }
    if (lo === hi) {
      lo -= 1;
      hi += 1;
    }
    const pad = (hi - lo) * 0.1;
    const minVal = lo - pad;
    const maxVal = hi + pad;
    const minIdx = series[0]!.index;
    const maxIdx = Math.max(minIdx + 1, series[series.length - 1]!.index);

    const toX = (idx: number) => PAD.left + ((idx - minIdx) / (maxIdx - minIdx)) * (W - PAD.left - PAD.right);
    const toY = (v: number) => H - PAD.bottom - ((v - minVal) / (maxVal - minVal)) * (H - PAD.top - PAD.bottom);

    const d = series.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(p.index).toFixed(1)},${toY(p.val).toFixed(1)}`).join(' ');
    const bY = baseline !== null ? toY(baseline) : null;
    return { minY: minVal, maxY: maxVal, pathD: d, baseY: bY };
  }, [series, baseline]);

  const fmtVal = (v: number): string => {
    if (effectiveMetric === 'winRate') return f.percent(v);
    if (effectiveMetric === 'profitFactor') return f.number(v, 2);
    if (denom === 'points') return `${f.number(v, 1)} pts`;
    if (denom === 'ticks') return `${f.number(v, 0)} t`;
    return f.currency(v, currency ?? 'USD');
  };

  const latest = series.length > 0 ? series[series.length - 1]!.val : null;

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <h2>{t('reports.rollingTrends.title')}</h2>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="row" style={{ flexWrap: 'wrap', gap: '8px' }}>
          <div className="segmented">
            <button
              type="button"
              className={effectiveMetric === 'winRate' ? 'active' : ''}
              onClick={() => setMetric('winRate')}
            >
              {t('reports.crossMatrix.metric.winRate')}
            </button>
            {!hidePnl && (
              <button
                type="button"
                className={effectiveMetric === 'expectancy' ? 'active' : ''}
                onClick={() => setMetric('expectancy')}
              >
                {t('reports.crossMatrix.metric.expectancy')}
              </button>
            )}
            <button
              type="button"
              className={effectiveMetric === 'profitFactor' ? 'active' : ''}
              onClick={() => setMetric('profitFactor')}
            >
              {t('reports.crossMatrix.metric.profitFactor')}
            </button>
          </div>
          <div className="segmented">
            {WINDOWS.map((w) => (
              <button
                key={w}
                type="button"
                className={windowSize === w ? 'active' : ''}
                onClick={() => setWindowSize(w)}
              >
                {w}T
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="card-body stack" style={{ gap: '8px' }}>
        {trends.isLoading ? (
          <LoadingState />
        ) : series.length < 2 ? (
          <EmptyState message={t('reports.rollingTrends.empty', { window: windowSize })} />
        ) : (
          <>
            <div className="row" style={{ gap: '16px', fontSize: '0.82rem' }}>
              {latest !== null && (
                <span>
                  {t('reports.rollingTrends.latest', { window: windowSize })}:{' '}
                  <strong>{fmtVal(latest)}</strong>
                </span>
              )}
              {baseline !== null && (
                <span className="subtle">
                  {t('reports.rollingTrends.baseline')}: {fmtVal(baseline)}
                </span>
              )}
            </div>

            <svg
              viewBox={`0 0 ${W} ${H}`}
              style={{ width: '100%', height: 'auto', display: 'block' }}
              role="img"
              aria-label={t('reports.rollingTrends.title')}
            >
              {[0, 0.5, 1].map((frac) => {
                const y = PAD.top + frac * (H - PAD.top - PAD.bottom);
                const val = maxY - frac * (maxY - minY);
                return (
                  <g key={frac}>
                    <line
                      x1={PAD.left}
                      y1={y}
                      x2={W - PAD.right}
                      y2={y}
                      stroke="var(--color-chart-grid, rgba(128,128,128,0.18))"
                      strokeWidth="1"
                    />
                    <text
                      x={PAD.left - 8}
                      y={y + 4}
                      textAnchor="end"
                      fontSize="10"
                      fill="var(--color-text-muted)"
                    >
                      {fmtVal(val)}
                    </text>
                  </g>
                );
              })}

              {baseY !== null && (
                <line
                  x1={PAD.left}
                  y1={baseY}
                  x2={W - PAD.right}
                  y2={baseY}
                  stroke="var(--color-text-muted)"
                  strokeDasharray="4 4"
                  strokeWidth="1.2"
                />
              )}

              <path
                d={pathD}
                fill="none"
                stroke="var(--color-accent, #3b82f6)"
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />

              <text x={PAD.left} y={H - 8} fontSize="10" fill="var(--color-text-muted)">
                #{series[0]!.index}
              </text>
              <text x={W - PAD.right} y={H - 8} textAnchor="end" fontSize="10" fill="var(--color-text-muted)">
                #{series[series.length - 1]!.index}
              </text>
            </svg>
          </>
        )}
      </div>
    </div>
  );
}
