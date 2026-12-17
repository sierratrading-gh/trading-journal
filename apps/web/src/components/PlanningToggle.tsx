import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TradePlanning } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { cx } from '../utils/cx';
import styles from './PlanningToggle.module.css';

/**
 * Was this entry planned, or an impulse? A three-state toggle rendered as two grouped
 * buttons: planned, unplanned, or neither (null — the default, and never a fault).
 * Clicking the already-active half clears back to unset. Cascades across the trade's
 * decision server-side, so a copy-fleet is judged once.
 */
export function PlanningToggle({
  tradeId,
  planning,
  onSaved,
  compact,
}: {
  tradeId: string;
  planning: TradePlanning | null;
  /** Extra refresh for views that keep their own query (the Cockpit feed). */
  onSaved?: () => void;
  /** Initials only ("P" / "U") — for dense rows like the Cockpit feed. */
  compact?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const save = useMutation({
    mutationFn: (next: TradePlanning | null) => api.setTradePlanning(tradeId, next),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['trade'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpit'] });
      onSaved?.();
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const seg = (value: TradePlanning) => {
    const on = planning === value;
    return (
      <button
        type="button"
        className={cx(styles.seg, on && (value === 'planned' ? styles.onPlanned : styles.onUnplanned))}
        aria-pressed={on}
        disabled={save.isPending}
        // Clicking the active half clears back to "not judged".
        onClick={() => save.mutate(on ? null : value)}
        title={t(`planning.${value}.hint`)}
      >
        {compact ? t(`planning.${value}.short`) : t(`planning.${value}`)}
      </button>
    );
  };

  return (
    <div className={styles.group} role="group" aria-label={t('planning.label')}>
      {seg('planned')}
      {seg('unplanned')}
    </div>
  );
}
