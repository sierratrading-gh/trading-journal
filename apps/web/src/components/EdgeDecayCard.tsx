import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { EdgeDecayResult, EdgeDecayChangePoint, DayTypeMix } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { EmptyState } from './states';
import { InfoTip } from './InfoTip';
import { MaskedPnl } from './values';
import styles from './EdgeDecayCard.module.css';

/**
 * CUSUM / rolling-expectancy edge-decay panel. The line is the cumulative
 * deviation of each decision's P/L from the opening baseline (the established edge): flat means
 * you're holding your edge, a sustained downward slope means it's fading. Change points — where a
 * tabular CUSUM detects a real shift — are marked and attributed via the §4.3 day-type tags, so a
 * faded edge ("edge decayed") is told apart from a changed market ("regime shifted").
 */
export function EdgeDecayCard({ data, currency }: { data: EdgeDecayResult | null; currency?: string }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();
  const cur = currency ?? 'USD';

  if (!data) {
    return (
      <div className="card">
        <div className="card-header">
          <h2>{t('reports.section.edgeDecay')} <InfoTip k="reports.edgeDecay.hint" /></h2>
        </div>
        <div className="card-body">
          <EmptyState message={t('reports.edgeDecay.empty')} />
        </div>
      </div>
    );
  }

  const overallCls = data.verdict === 'decayed' ? styles.decayed : data.verdict === 'improved' ? styles.improved : undefined;

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reports.section.edgeDecay')} <InfoTip k="reports.edgeDecay.hint" /></h2>
      </div>
      <div className="card-body">
        <div className={styles.head}>
          <span className={`${styles.verdict} ${overallCls ?? ''}`}>{t(`reports.edgeDecay.verdict.${data.verdict}`)}</span>
          <span className="subtle">
            {t('reports.edgeDecay.baseline', { value: hidePnl ? PNL_MASK : f.currency(data.targetUsd, cur), n: data.sampleSize })}
          </span>
        </div>

        <Chart data={data} />

        {data.changePoints.length === 0 ? (
          <p className="subtle">{t('reports.edgeDecay.stableNote')}</p>
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>{t('reports.edgeDecay.col.when')}</th>
                  <th>{t('reports.edgeDecay.col.shift')}</th>
                  <th className="num">{t('reports.edgeDecay.col.expectancy')}</th>
                  <th>{t('reports.edgeDecay.col.reading')}</th>
                </tr>
              </thead>
              <tbody>
                {data.changePoints.map((cp) => (
                  <tr key={cp.index}>
                    <td>{cp.date ?? t('reports.edgeDecay.tradeN', { n: cp.index + 1 })}</td>
                    <td>{describeShift(cp, t)}</td>
                    <td className="num">
                      <MaskedPnl>
                        <span className={cp.beforeMeanUsd > 0 ? 'pnl-positive' : cp.beforeMeanUsd < 0 ? 'pnl-negative' : undefined}>{f.currency(cp.beforeMeanUsd, cur)}</span>
                        <span className="subtle"> → </span>
                        <span className={cp.afterMeanUsd > 0 ? 'pnl-positive' : cp.afterMeanUsd < 0 ? 'pnl-negative' : undefined}>{f.currency(cp.afterMeanUsd, cur)}</span>
                      </MaskedPnl>
                    </td>
                    <td>
                      <span className={cp.direction === 'down' ? styles.decayed : styles.improved}>
                        {t(`reports.edgeDecay.cp.${cp.verdict}`)}
                      </span>
                    </td>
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

/** The dominant day-type mix change behind a change point, e.g. "trend 86% → 14%". */
function describeShift(cp: EdgeDecayChangePoint, t: TFunction): string {
  const shift = cp.dayTypeShift;
  if (!shift) return '—';
  const keys: (keyof Omit<DayTypeMix, 'known'>)[] = ['trend', 'range', 'chop'];
  let best: keyof Omit<DayTypeMix, 'known'> = 'trend';
  let bestDelta = -1;
  for (const k of keys) {
    const d = Math.abs(shift.after[k] - shift.before[k]);
    if (d > bestDelta) {
      bestDelta = d;
      best = k;
    }
  }
  if (bestDelta < 0.01) return t('reports.edgeDecay.mixStable');
  return t('reports.edgeDecay.mixShift', {
    type: t(`reports.dayType.${best}`),
    before: f0(shift.before[best]),
    after: f0(shift.after[best]),
  });
}

function f0(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

/** Cumulative-deviation-from-baseline line with change-point markers. */
function Chart({ data }: { data: EdgeDecayResult }): JSX.Element | null {
  const pts = data.points;
  if (pts.length < 2) return null;

  const W = 640;
  const H = 140;
  const padX = 8;
  const padY = 12;
  const xs = pts.map((p) => p.cusum);
  const min = Math.min(0, ...xs);
  const max = Math.max(0, ...xs);
  const span = max - min || 1;
  const x = (i: number): number => padX + (i * (W - 2 * padX)) / (pts.length - 1);
  const y = (v: number): number => padY + (1 - (v - min) / span) * (H - 2 * padY);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.cusum).toFixed(1)}`).join(' ');
  const zeroY = y(0);

  return (
    <svg className={styles.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="edge-decay cusum">
      <line className={styles.zero} x1={padX} y1={zeroY} x2={W - padX} y2={zeroY} />
      {data.changePoints.map((cp) => (
        <line
          key={cp.index}
          className={`${styles.marker} ${cp.direction === 'down' ? styles.markerDown : styles.markerUp}`}
          x1={x(cp.index)}
          y1={padY}
          x2={x(cp.index)}
          y2={H - padY}
        />
      ))}
      <path className={styles.curveLine} d={line} />
    </svg>
  );
}
