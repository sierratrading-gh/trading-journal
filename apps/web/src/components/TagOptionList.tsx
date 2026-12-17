import { useTranslation } from 'react-i18next';
import type { TagDto } from '@trading-journal/shared';
import { cx } from '../utils/cx';
import { groupByValence, sortTags } from '../utils/tagGroups';
import styles from './tagPicker.module.css';

/**
 * The body of a "+" tag picker popover: the available tags as toggleable rows.
 * Emotion tags are split into labelled positive / negative groups (positives first,
 * unclassified last) with a rule between them; other tag sets render as one flat
 * list. Shared by TradeTagsHeader and DayEmotionsCard so both splits stay identical.
 */
export function TagOptionList({
  available,
  selectedIds,
  disabled,
  onToggle,
}: {
  available: TagDto[];
  selectedIds: Set<string>;
  disabled: boolean;
  onToggle: (id: string) => void;
}): JSX.Element {
  const { t } = useTranslation();

  if (available.length === 0)
    return <span className={cx('subtle', styles.tagAddEmpty)}>{t('detail.tags.empty')}</span>;

  const sorted = sortTags(available);
  const grouped = sorted.some((tg) => tg.type === 'emotion');

  const option = (tg: TagDto): JSX.Element => {
    const on = selectedIds.has(tg.id);
    return (
      <button
        key={tg.id}
        type="button"
        className={cx(styles.tagAddOption, on && styles.on)}
        onClick={() => onToggle(tg.id)}
        disabled={disabled}
        aria-pressed={on}
      >
        <span
          className={styles.tagDot}
          style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
        />
        <span>{tg.name}</span>
        {on && <span aria-hidden>✓</span>}
      </button>
    );
  };

  if (!grouped) return <>{sorted.map(option)}</>;

  const groups = groupByValence(sorted);
  // A single group needs no heading — there is nothing to split it from.
  if (groups.length < 2) return <>{sorted.map(option)}</>;

  return (
    <>
      {groups.map((g) => (
        <div key={g.valence ?? 'unset'} className={styles.tagAddGroup}>
          <span className={styles.tagAddGroupLabel}>
            {t(`tags.valence.${g.valence ?? 'unset'}`)}
          </span>
          {g.tags.map(option)}
        </div>
      ))}
    </>
  );
}
