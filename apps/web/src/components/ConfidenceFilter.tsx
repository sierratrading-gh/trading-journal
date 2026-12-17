import { useTranslation } from 'react-i18next';
import { CONFIDENCE_LEVELS, CONFIDENCE_UNRATED, type ConfidenceFilterValue } from '@trading-journal/shared';

const OPTIONS: ConfidenceFilterValue[] = [...[...CONFIDENCE_LEVELS].reverse(), CONFIDENCE_UNRATED];

/**
 * Multi-toggle confidence filter for the Trades list: 5 … 1 plus "not rated". Nothing
 * pressed means no filter (all trades). Six fixed options read faster as one inline
 * segmented row than behind a dropdown. The parent owns the (URL) state.
 */
export function ConfidenceFilter({
  selected,
  onChange,
}: {
  selected: readonly ConfidenceFilterValue[];
  onChange: (next: ConfidenceFilterValue[]) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const set = new Set(selected);
  const toggle = (v: ConfidenceFilterValue) => {
    const next = new Set(set);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    onChange(OPTIONS.filter((o) => next.has(o)));
  };
  return (
    <div className="segmented" role="group" aria-label={t('trades.filters.confidence')}>
      {OPTIONS.map((v) => {
        const on = set.has(v);
        const label = v === CONFIDENCE_UNRATED ? t('confidence.unset') : t('confidence.value', { n: v });
        return (
          <button key={v} type="button" className={on ? 'active' : ''} aria-pressed={on} title={label} onClick={() => toggle(v)}>
            {v === CONFIDENCE_UNRATED ? '–' : v}
          </button>
        );
      })}
    </div>
  );
}
