import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DAY_PERIODS, type DayPeriod, type TagDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useTags } from '../hooks/queries';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import { sortTags } from '../utils/tagGroups';
import { TagPickerPopover } from './TagPickerPopover';
import styles from './DayEmotionsCard.module.css';
import tag from './tagPicker.module.css';

/**
 * Per-day emotion journal on the Calendar Day view: three periods (pre-market /
 * mid-day / end-of-day), each a multi-select of the user's emotion tags. Emotions
 * are logged per calendar day (shared across accounts), independent of trades, so
 * this renders even on a no-trade day. Tags are created in Settings; this only
 * applies/removes them. Mirrors the chip + "+" popover pattern of TradeTagsHeader.
 */
export function DayEmotionsCard({
  date,
  emotions,
}: {
  date: string;
  emotions: Record<DayPeriod, TagDto[]>;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const tags = useTags();
  const available = sortTags((tags.data ?? []).filter((tg) => tg.type === 'emotion'));

  const setEmotions = useMutation({
    mutationFn: (v: { period: DayPeriod; tagIds: string[] }) =>
      api.setDayEmotions(date, v.period, v.tagIds),
    // Day query key is ['calendarDay', date, accounts]; prefix-invalidate all of them.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['calendarDay', date] }),
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const toggle = (period: DayPeriod, tagId: string, current: TagDto[]) => {
    const next = new Set(current.map((tg) => tg.id));
    if (next.has(tagId)) next.delete(tagId);
    else next.add(tagId);
    setEmotions.mutate({ period, tagIds: [...next] });
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('calendar.day.emotions')}</h2>
      </div>
      <div className="card-body stack">
        {DAY_PERIODS.map((period) => {
          const selected = emotions[period];
          return (
            <div key={period} className={styles.dayEmotionRow}>
              <span className={styles.dayEmotionLabel}>{t(`calendar.day.emotion.${period}`)}</span>
              <div className={tag.tradeTags}>
                {selected.map((tg) => (
                  <button
                    key={tg.id}
                    type="button"
                    className={cx(tag.tagChip, tag.on)}
                    onClick={() => toggle(period, tg.id, selected)}
                    disabled={setEmotions.isPending}
                    title={t('detail.tags.remove')}
                  >
                    <span
                      className={tag.tagDot}
                      style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
                    />
                    {tg.name}
                    <span className={tag.tagChipX} aria-hidden>
                      ×
                    </span>
                  </button>
                ))}
                <TagPickerPopover
                  available={available}
                  selectedIds={new Set(selected.map((tg) => tg.id))}
                  disabled={setEmotions.isPending}
                  onToggle={(tagId) => toggle(period, tagId, selected)}
                  label={t('calendar.day.emotion.add')}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
