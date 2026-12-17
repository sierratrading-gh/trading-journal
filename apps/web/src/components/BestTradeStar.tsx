import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError } from '../api/client';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { cx } from '../utils/cx';
import styles from './BestTradeStar.module.css';

/**
 * The SMB "one good trade a day" star: nominates this trade as its session
 * day's single best-executed trade. One per day — starring here replaces any prior pick.
 * Only meaningful for closed trades.
 */
export function BestTradeStar({ tradeId, bestOfDay }: { tradeId: string; bestOfDay: boolean }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const toggle = useMutation({
    mutationFn: () => api.setBestTradeOfDay(tradeId, !bestOfDay),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['trade'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpit'] });
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  return (
    <button
      type="button"
      className={cx(styles.star, bestOfDay && styles.on)}
      onClick={() => toggle.mutate()}
      disabled={toggle.isPending}
      aria-pressed={bestOfDay}
      title={bestOfDay ? t('detail.bestTrade.on') : t('detail.bestTrade.off')}
    >
      <span aria-hidden>{bestOfDay ? '★' : '☆'}</span>
      <span>{t('detail.bestTrade.label')}</span>
    </button>
  );
}
