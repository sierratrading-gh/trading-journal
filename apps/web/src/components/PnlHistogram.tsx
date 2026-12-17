import { useTranslation } from 'react-i18next';
import type { HistogramBucket } from '@trading-journal/shared';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { cx } from '../utils/cx';
import styles from './PnlHistogram.module.css';

/**
 * P/L-per-trade distribution as vertical bars. Bar height ∝ trade count; colour by the
 * bucket's side of zero. The range hugs the actual min/max, so the zero mark sits at its
 * true position (and is hidden for a one-sided set). Categorical, so it uses plain DOM
 * bars rather than a time-series chart.
 */
export function PnlHistogram({
  buckets,
  currency,
  suffix,
}: {
  buckets: HistogramBucket[];
  currency?: string;
  /** Unit suffix for non-currency values (e.g. "R" for the R-multiple distribution). */
  suffix?: string;
}): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();
  if (buckets.length === 0) return null;

  const maxCount = Math.max(...buckets.map((b) => b.count), 1);
  const money = (n: number): string =>
    hidePnl ? PNL_MASK : currency ? f.currency(n, currency) : `${f.signed(n)}${suffix ?? ''}`;

  const lo = buckets[0]!.lower;
  const hi = buckets[buckets.length - 1]!.upper;
  // Place the "0" label where break-even actually falls; omit it when every trade is one-sided.
  const zeroFrac = lo < 0 && hi > 0 ? (0 - lo) / (hi - lo) : null;

  return (
    <div className={styles.histogram}>
      <div className={styles.histogramBars}>
        {buckets.map((b, i) => {
          const mid = (b.lower + b.upper) / 2;
          const cls = mid > 0 ? 'pos' : mid < 0 ? 'neg' : '';
          const title = t('reports.histogram.bucket', {
            range: `${money(b.lower)} … ${money(b.upper)}`,
            count: b.count,
            pnl: money(b.netPnl),
          });
          return (
            <div key={i} className={styles.histogramBarWrap} title={title}>
              <div className={cx(styles.histogramBar, styles[cls])} style={{ height: `${(b.count / maxCount) * 100}%` }} />
            </div>
          );
        })}
      </div>
      <div className={cx(styles.histogramAxis, 'subtle')}>
        <span>{money(lo)}</span>
        {zeroFrac != null && (
          <span className={styles.histogramAxisZero} style={{ left: `${zeroFrac * 100}%` }}>
            0
          </span>
        )}
        <span>{money(hi)}</span>
      </div>
    </div>
  );
}
