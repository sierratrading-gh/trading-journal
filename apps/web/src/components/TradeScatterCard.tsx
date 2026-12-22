import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { AnalyticsQuery, ScatterTradePoint } from '@trading-journal/shared';
import { useTradeScatter } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { usePrivacy } from '../state/PrivacyContext';
import { EmptyState, LoadingState } from './states';

type ScatterPreset = 'mae_pnl' | 'mfe_pnl' | 'mae_mfe' | 'duration_pnl';

export interface TradeScatterCardProps {
  query: AnalyticsQuery;
  currency?: string | null;
  denom?: AnalyticsQuery['denom'];
}

const W = 680;
const H = 290;
const PAD = { top: 18, right: 20, bottom: 34, left: 64 };

export function TradeScatterCard({
  query,
  currency,
  denom = 'currency',
}: TradeScatterCardProps): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const navigate = useNavigate();
  const { hidePnl } = usePrivacy();

  const [preset, setPreset] = useState<ScatterPreset>('mae_pnl');
  const [hovered, setHovered] = useState<ScatterTradePoint | null>(null);
  const scatter = useTradeScatter(query);

  const plotted = useMemo(() => {
    const pts = scatter.data?.points ?? [];
    const out: Array<{ pt: ScatterTradePoint; x: number; y: number }> = [];
    for (const pt of pts) {
      const yVal = hidePnl ? pt.rMultiple : pt.pnl;
      if (preset === 'mae_pnl' && pt.mae !== null && yVal !== null) {
        out.push({ pt, x: pt.mae, y: yVal });
      } else if (preset === 'mfe_pnl' && pt.mfe !== null && yVal !== null) {
        out.push({ pt, x: pt.mfe, y: yVal });
      } else if (preset === 'mae_mfe' && pt.mae !== null && pt.mfe !== null) {
        out.push({ pt, x: pt.mae, y: pt.mfe });
      } else if (preset === 'duration_pnl' && pt.durationSec !== null && yVal !== null) {
        out.push({ pt, x: pt.durationSec / 60, y: yVal });
      }
    }
    return out;
  }, [scatter.data, preset, hidePnl]);

  const bounds = useMemo(() => {
    if (plotted.length === 0) return { minX: 0, maxX: 1, minY: -1, maxY: 1 };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of plotted) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    minX = Math.min(0, minX);
    if (maxX === minX) maxX = minX + 1;
    if (maxY === minY) {
      maxY = minY + 1;
      minY = minY - 1;
    }
    const padY = (maxY - minY) * 0.08;
    const padX = (maxX - minX) * 0.04;
    return { minX: Math.max(0, minX - padX), maxX: maxX + padX, minY: minY - padY, maxY: maxY + padY };
  }, [plotted]);

  const toSvgX = (x: number): number =>
    PAD.left + ((x - bounds.minX) / (bounds.maxX - bounds.minX)) * (W - PAD.left - PAD.right);
  const toSvgY = (y: number): number =>
    H - PAD.bottom - ((y - bounds.minY) / (bounds.maxY - bounds.minY)) * (H - PAD.top - PAD.bottom);

  const fmtMoney = (v: number): string => {
    if (hidePnl) return `${v >= 0 ? '+' : ''}${f.number(v, 2)}R`;
    if (denom === 'points') return `${f.number(v, 1)} pts`;
    if (denom === 'ticks') return `${f.number(v, 0)} t`;
    return f.currency(v, currency ?? 'USD');
  };

  const zeroY = bounds.minY <= 0 && bounds.maxY >= 0 ? toSvgY(0) : null;

  return (
    <div className="card">
      <div className="card-header" style={{ flexWrap: 'wrap', gap: '8px' }}>
        <h2>{t('reports.scatter.title')}</h2>
        <div className="spacer" style={{ flex: 1 }} />
        <div className="segmented">
          {(['mae_pnl', 'mfe_pnl', 'mae_mfe', 'duration_pnl'] as const).map((p) => (
            <button
              key={p}
              type="button"
              className={preset === p ? 'active' : ''}
              onClick={() => setPreset(p)}
            >
              {t(`reports.scatter.preset.${p}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="card-body stack" style={{ gap: '8px' }}>
        {scatter.isLoading ? (
          <LoadingState />
        ) : plotted.length === 0 ? (
          <EmptyState message={t('reports.scatter.empty')} />
        ) : (
          <>
            <div className="row" style={{ minHeight: '22px', fontSize: '0.82rem', gap: '12px' }}>
              {hovered ? (
                <>
                  <strong>{hovered.contractSymbol}</strong>
                  <span className={hovered.pnl >= 0 ? 'pnl-positive' : 'pnl-negative'}>
                    {fmtMoney(hidePnl ? (hovered.rMultiple ?? 0) : hovered.pnl)}
                  </span>
                  {hovered.mae !== null && (
                    <span className="subtle">MAE: {fmtMoney(hovered.mae)}</span>
                  )}
                  {hovered.mfe !== null && (
                    <span className="subtle">MFE: {fmtMoney(hovered.mfe)}</span>
                  )}
                  {hovered.durationSec !== null && (
                    <span className="subtle">{f.duration(hovered.durationSec)}</span>
                  )}
                  <span className="subtle">({t('reports.scatter.clickHint')})</span>
                </>
              ) : (
                <span className="subtle">
                  {t('reports.scatter.subtitle', { count: plotted.length })}
                </span>
              )}
            </div>

            <svg
              viewBox={`0 0 ${W} ${H}`}
              style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
              role="img"
              aria-label={t('reports.scatter.title')}
            >
              {/* Grid lines */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = PAD.top + frac * (H - PAD.top - PAD.bottom);
                const val = bounds.maxY - frac * (bounds.maxY - bounds.minY);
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
                      {preset === 'mae_mfe' ? fmtMoney(val) : fmtMoney(val)}
                    </text>
                  </g>
                );
              })}

              {/* Zero P&L reference line */}
              {zeroY !== null && (
                <line
                  x1={PAD.left}
                  y1={zeroY}
                  x2={W - PAD.right}
                  y2={zeroY}
                  stroke="var(--color-text-muted)"
                  strokeDasharray="4 4"
                  strokeWidth="1"
                />
              )}

              {/* X-axis ticks */}
              {[0, 0.5, 1].map((frac) => {
                const x = PAD.left + frac * (W - PAD.left - PAD.right);
                const val = bounds.minX + frac * (bounds.maxX - bounds.minX);
                return (
                  <text
                    key={frac}
                    x={x}
                    y={H - 10}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--color-text-muted)"
                  >
                    {preset === 'duration_pnl' ? `${Math.round(val)}m` : fmtMoney(val)}
                  </text>
                );
              })}

              {/* Dots */}
              {plotted.map(({ pt, x, y }) => {
                const cx = toSvgX(x);
                const cy = toSvgY(y);
                const win = pt.pnl >= 0;
                const isHover = hovered?.id === pt.id;
                return (
                  <circle
                    key={pt.id}
                    cx={cx}
                    cy={cy}
                    r={isHover ? 6 : 4}
                    fill={win ? 'var(--color-chart-up, #22c55e)' : 'var(--color-chart-down, #ef4444)'}
                    fillOpacity={isHover ? 1 : 0.72}
                    stroke={isHover ? 'var(--color-text)' : 'none'}
                    strokeWidth={isHover ? 1.5 : 0}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHovered(pt)}
                    onMouseLeave={() => setHovered((curr) => (curr?.id === pt.id ? null : curr))}
                    onClick={() => navigate(`/trades/${pt.id}`)}
                  />
                );
              })}
            </svg>
          </>
        )}
      </div>
    </div>
  );
}
