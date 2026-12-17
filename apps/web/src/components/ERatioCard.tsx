import { useTranslation } from 'react-i18next';
import type { ERatioAnalysis, ERatioCurve } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { EmptyState } from './states';
import { MaskedPnl } from './values';
import { InfoTip } from './InfoTip';
import styles from './ERatioCard.module.css';

/**
 * Per-setup E-ratio curves — Curtis Faith's entry-edge metric plotted over
 * holding time. For each setup and horizon, the average ATR-normalized favorable excursion
 * over the average adverse one: E > 1 means the entry hands you more reward than heat, and
 * the horizon where E peaks is that setup's natural hold time. ATR-normalization makes the
 * curves comparable across volatility regimes. Empty state stands in below the min sample.
 */
export function ERatioCard({ data }: { data: ERatioAnalysis }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reports.section.eRatio')} <InfoTip k="reports.eRatio.hint" /></h2>
      </div>
      <div className="card-body">
        {data.length === 0 ? (
          <EmptyState message={t('reports.eRatio.empty')} />
        ) : (
          <div className="stack">
            {data.map((setup) => (
              <div key={setup.playbookId ?? '__untagged__'} className={styles.setup}>
                <h3 className={styles.name}>
                  <span className={styles.dot} style={{ background: setup.playbookColor ?? 'var(--color-border)' }} />
                  {setup.playbookName ?? t('reports.eRatio.untagged')}
                  {setup.peakHorizonSec !== null && (
                    <span className={styles.peak}>{t('reports.eRatio.peak', { at: f.duration(setup.peakHorizonSec) })}</span>
                  )}
                </h3>
                <div className={styles.layout}>
                  <Curve setup={setup} />
                  <div className="table-wrap">
                    <table className="data">
                      <thead>
                        <tr>
                          <th>{t('reports.eRatio.col.horizon')}</th>
                          <th className="num">{t('reports.eRatio.col.eRatio')}</th>
                          <th className="num">{t('reports.eRatio.col.mfe')}</th>
                          <th className="num">{t('reports.eRatio.col.mae')}</th>
                          <th className="num">{t('reports.eRatio.col.n')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {setup.points.map((p) => (
                          <tr key={p.horizonSec}>
                            <td>{f.duration(p.horizonSec)}</td>
                            <td className="num">
                              {p.eRatio !== null ? (
                                <span className={p.eRatio >= 1 ? styles.good : styles.bad}>{f.number(p.eRatio, 2)}</span>
                              ) : (
                                <span className="subtle">—</span>
                              )}
                            </td>
                            <td className="num"><MaskedPnl>{f.number(p.avgMfeAtr, 2)}</MaskedPnl></td>
                            <td className="num"><MaskedPnl>{f.number(p.avgMaeAtr, 2)}</MaskedPnl></td>
                            <td className="num">{p.n}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A small line chart of E-ratio vs holding horizon, with a dashed E=1 baseline. */
function Curve({ setup }: { setup: ERatioCurve }): JSX.Element | null {
  const f = useFormat();
  const pts = setup.points.filter((p): p is typeof p & { eRatio: number } => p.eRatio !== null);
  if (pts.length < 2) return null; // nothing to draw a line between

  const W = 220;
  const H = 96;
  const padX = 8;
  const padTop = 8;
  const padBottom = 16;
  const maxE = Math.max(2, ...pts.map((p) => p.eRatio));
  const x = (i: number): number => padX + (i * (W - 2 * padX)) / (pts.length - 1);
  const y = (v: number): number => padTop + (1 - v / maxE) * (H - padTop - padBottom);
  const color = setup.playbookColor ?? 'var(--color-primary)';
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.eRatio).toFixed(1)}`).join(' ');
  const baselineY = y(1);

  return (
    <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={setup.playbookName ?? undefined}>
      {baselineY > padTop && baselineY < H - padBottom && (
        <line className={styles.baseline} x1={padX} y1={baselineY} x2={W - padX} y2={baselineY} />
      )}
      <path className={styles.curve} d={line} style={{ stroke: color }} />
      {pts.map((p, i) => (
        <g key={p.horizonSec}>
          <circle className={styles.node} cx={x(i)} cy={y(p.eRatio)} r={3} style={{ fill: color }} />
          <text className={styles.axis} x={x(i)} y={H - 4} textAnchor="middle">
            {f.duration(p.horizonSec)}
          </text>
        </g>
      ))}
    </svg>
  );
}
