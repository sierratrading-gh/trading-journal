import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CONFIDENCE_LEVELS, type TradeConfidence } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { cx } from '../utils/cx';
import styles from './ConfidencePicker.module.css';

/**
 * Conviction at entry, 1 (least) … 5 (most confident): five grouped buttons. Nothing
 * pressed means "not rated", the default and never a fault. Clicking the active value
 * clears it. Cascades across the trade's decision server-side, so a copy-fleet is
 * rated once.
 */
export function ConfidencePicker({
  tradeId,
  confidence,
  onSaved,
  compact,
  pending,
}: {
  tradeId: string;
  confidence: TradeConfidence | null;
  /** Extra refresh for views that keep their own query (the Cockpit feed). */
  onSaved?: () => void;
  /** Tighter segments, for dense rows like the Cockpit feed. */
  compact?: boolean;
  /** Pulse to draw the eye: a live entry still waiting for its rating. */
  pending?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const save = useMutation({
    mutationFn: (next: TradeConfidence | null) => api.setTradeConfidence(tradeId, next),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['trade'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpit'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
      onSaved?.();
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  return (
    <div
      className={cx(styles.group, compact && styles.compact, pending && confidence === null && styles.pending)}
      role="group"
      aria-label={t('confidence.label')}
      title={t('confidence.hint')}
    >
      {CONFIDENCE_LEVELS.map((level) => {
        const on = confidence === level;
        return (
          <button
            key={level}
            type="button"
            className={cx(styles.seg, on && styles.on)}
            aria-pressed={on}
            aria-label={t('confidence.value', { n: level })}
            disabled={save.isPending}
            // Clicking the active value clears back to "not rated".
            onClick={() => save.mutate(on ? null : level)}
          >
            {level}
          </button>
        );
      })}
    </div>
  );
}
