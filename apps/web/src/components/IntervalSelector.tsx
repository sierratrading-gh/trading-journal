import { useTranslation } from 'react-i18next';
import { CHART_INTERVALS } from '@trading-journal/shared';
import { SelectMenu } from './SelectMenu';
import styles from './IntervalSelector.module.css';

interface Props {
  value: string;
  onChange: (key: string) => void;
}

/**
 * Compact dropdown to pick the chart's bar interval (1s … 4h). The raw 1s bars are
 * aggregated client-side, so changing this is instant — no refetch. Interval keys
 * (1s, 5m, 4h) are universal symbols and intentionally not translated.
 */
export function IntervalSelector({ value, onChange }: Props): JSX.Element {
  const { t } = useTranslation();
  return (
    <span className={styles.intervalSelector}>
      <span className="muted">{t('chart.interval')}</span>
      <SelectMenu
        value={value}
        onChange={onChange}
        ariaLabel={t('chart.interval')}
        size="sm"
        options={CHART_INTERVALS.map((i) => ({ value: i.key, label: i.key }))}
      />
    </span>
  );
}
