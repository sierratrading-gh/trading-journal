import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { confidenceCalibration, type AnalyticsQuery, type CalibrationVerdict } from '@trading-journal/shared';
import { useAnalyticsBreakdown } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { EmptyState, LoadingState } from './states';
import { InfoTip } from './InfoTip';
import { cx } from '../utils/cx';
import styles from './ConfidenceCalibrationCard.module.css';

type Denom = NonNullable<AnalyticsQuery['denom']>;

const VERDICT_CLASS: Record<CalibrationVerdict, string | undefined> = {
  calibrated: styles.good,
  inverted: styles.bad,
  flat: styles.neutral,
  insufficient: styles.neutral,
};

/**
 * Confidence calibration: does conviction at entry actually track results? One row per
 * level (5 → 1, then not rated) with sample size, win rate, expectancy (a zero-centred
 * bar) and avg R, plus a rank-correlation verdict. Reuses the `confidence` breakdown,
 * so it honors the page's filters, unit (trade/decision) and P/L denomination.
 */
export function ConfidenceCalibrationCard({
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
  const { hidePnl } = usePrivacy();
  const cur = currency ?? 'USD';
  const breakdown = useAnalyticsBreakdown('confidence', query);
  const cal = useMemo(() => confidenceCalibration(breakdown.data?.groups ?? []), [breakdown.data]);

  const money = (v: number): string =>
    hidePnl
      ? PNL_MASK
      : denom === 'currency'
        ? f.currency(v, cur)
        : `${f.number(v, denom === 'ticks' ? 1 : 2)} ${t(`reports.unit.${denom}`)}`;
  const maxAbs = Math.max(1e-9, ...cal.rows.map((r) => Math.abs(r.stats.expectancy)));

  return (
    <div className="card">
      <div className="card-header">
        <h2>
          {t('reports.calibration.title')} <InfoTip k="info.reports.calibration" />
        </h2>
        <div className="spacer" style={{ flex: 1 }} />
        {cal.ratedCount > 0 && (
          <span className={cx(styles.verdict, VERDICT_CLASS[cal.verdict])} title={cal.rho !== null ? `ρ = ${f.number(cal.rho, 2)}` : undefined}>
            {t(`reports.calibration.verdict.${cal.verdict}`)}
          </span>
        )}
      </div>
      <div className="card-body">
        {breakdown.isLoading ? (
          <LoadingState />
        ) : cal.ratedCount === 0 ? (
          <EmptyState message={t('reports.calibration.empty')} />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('confidence.label')}</th>
                    <th className="num">{t(query.unit === 'decision' ? 'reports.unit.decisions' : 'reports.col.trades')}</th>
                    <th className="num">{t('reports.col.winRate')}</th>
                    <th className="num">{t('reports.col.expectancy')}</th>
                    <th className={styles.barCol} aria-hidden />
                    <th className="num">{t('reports.calibration.avgR')}</th>
                  </tr>
                </thead>
                <tbody>
                  {cal.rows.map((r) => {
                    const e = r.stats.expectancy;
                    const width = `${(Math.abs(e) / maxAbs) * 50}%`;
                    return (
                      <tr
                        key={r.level ?? 'unrated'}
                        className={cx(r.lowSample && styles.lowSample, r.level === null && styles.unrated)}
                        title={r.lowSample ? t('reports.calibration.lowSample') : undefined}
                      >
                        <td>{r.level === null ? t('confidence.unset') : t('confidence.value', { n: r.level })}</td>
                        <td className="num">{r.stats.tradeCount}</td>
                        <td className="num">{f.percent(r.stats.winRate)}</td>
                        <td className={cx('num', e > 0 ? 'pnl-positive' : e < 0 ? 'pnl-negative' : undefined)}>{money(e)}</td>
                        <td className={styles.barCol}>
                          <div className={styles.track}>
                            <span className={styles.axis} />
                            {!hidePnl && e !== 0 && (
                              <span
                                className={cx(styles.bar, e > 0 ? styles.barPos : styles.barNeg)}
                                style={e > 0 ? { left: '50%', width } : { right: '50%', width }}
                              />
                            )}
                          </div>
                        </td>
                        <td className="num">{r.stats.avgR !== null ? `${f.signed(r.stats.avgR)}R` : '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="subtle" style={{ margin: 'var(--space-2) 0 0' }}>
              {t('reports.calibration.ratedShare', {
                share: cal.ratedShare !== null ? f.percent(cal.ratedShare) : '—',
                rated: cal.ratedCount,
                total: cal.totalCount,
              })}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
