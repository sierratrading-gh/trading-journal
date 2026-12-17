import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError } from '../api/client';
import { useReadinessChecks } from '../hooks/queries';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import styles from './DayReadinessCard.module.css';

/**
 * The "Mental readiness gate" on the Calendar Day view: a configurable go/no-go
 * self-check (sleep, emotional state, distractions, recovery from yesterday) the
 * trader ticks before touching the market. The checklist is created in Settings;
 * this only marks checks done/undone for the day. Logged per calendar day (shared
 * across accounts), independent of trades, so it renders even on a no-trade day.
 * Sits directly above the emotions card. Mirrors DayEmotionsCard's data flow.
 */
export function DayReadinessCard({
  date,
  checkedIds,
}: {
  date: string;
  checkedIds: string[];
}): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const checks = useReadinessChecks();
  const items = checks.data ?? [];

  const setReadiness = useMutation({
    mutationFn: (ids: string[]) => api.setDayReadiness(date, ids),
    // Day query key is ['calendarDay', date, accounts]; prefix-invalidate all of them.
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['calendarDay', date] }),
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  // Don't clutter the day view for users who haven't set up a checklist.
  if (items.length === 0) return null;

  const checked = new Set(checkedIds);
  const done = items.filter((c) => checked.has(c.id)).length;
  const total = items.length;
  const allClear = done === total;

  const toggle = (id: string) => {
    const next = new Set(checked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setReadiness.mutate([...next]);
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('calendar.day.readiness')}</h2>
        <div className="spacer" style={{ flex: 1 }} />
        <span className={cx(styles.readinessStatus, allClear ? styles.go : styles.hold)}>
          {allClear ? t('calendar.day.readiness.go') : t('calendar.day.readiness.hold')}
          <span className={styles.readinessCount}>{t('calendar.day.readiness.count', { done, total })}</span>
        </span>
      </div>
      <div className="card-body">
        <ul className={styles.readinessList}>
          {items.map((c) => {
            const on = checked.has(c.id);
            return (
              <li key={c.id}>
                <label className={cx(styles.readinessItem, on && styles.on)}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggle(c.id)}
                    disabled={setReadiness.isPending}
                  />
                  <span className={styles.readinessLabel}>{c.label}</span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
