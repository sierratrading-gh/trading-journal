import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { CreateMissedTradeDto, MissedTradeDto, TradeDirection } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useMissedTrades } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { PNL_MASK, usePrivacy } from '../state/PrivacyContext';
import { useToast } from '../state/ToastContext';
import { cx } from '../utils/cx';
import styles from './MissedTradesCard.module.css';

/**
 * The missed-trade quick log: a lightweight per-day list of trades the trader
 * SKIPPED (symbol, time, direction, why). With a trigger time set, each can be scored against
 * stored 1s bars to price the hesitation cost — the move the skipped trade would have offered.
 */
export function MissedTradesCard({ date }: { date: string }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { hidePnl } = usePrivacy();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const missed = useMissedTrades(date);
  const items = missed.data ?? [];

  const [symbol, setSymbol] = useState('');
  const [direction, setDirection] = useState<TradeDirection>('long');
  const [occurred, setOccurred] = useState('');
  const [reason, setReason] = useState('');

  const invalidate = () => void queryClient.invalidateQueries({ queryKey: ['missedTrades', date] });
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const create = useMutation({
    mutationFn: (body: CreateMissedTradeDto) => api.createMissedTrade(body),
    onSuccess: () => {
      setSymbol('');
      setOccurred('');
      setReason('');
      invalidate();
    },
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteMissedTrade(id),
    onSuccess: invalidate,
    onError: onErr,
  });
  const score = useMutation({
    mutationFn: (id: string) => api.scoreMissedTrade(id),
    onSuccess: invalidate,
    onError: onErr,
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!symbol.trim()) return;
    create.mutate({
      tradingDate: date,
      symbolRoot: symbol.trim().toUpperCase(),
      direction,
      // datetime-local is interpreted in the browser tz → ISO UTC (fine when it matches the trading tz).
      occurredAtUtc: occurred ? new Date(occurred).toISOString() : null,
      reason: reason.trim() || null,
    });
  };

  const cost = (m: MissedTradeDto): JSX.Element => {
    if (m.hesitationUsd !== null) {
      return (
        <span className={styles.cost}>
          {t('missed.cost', { amount: hidePnl ? PNL_MASK : f.currency(-m.hesitationUsd, 'USD') })}
        </span>
      );
    }
    if (m.scoredAt) return <span className="subtle">{t('missed.noData')}</span>;
    if (!m.occurredAtUtc) return <span className="subtle">{t('missed.noTime')}</span>;
    return (
      <button className="btn btn-sm" onClick={() => score.mutate(m.id)} disabled={score.isPending}>
        {t('missed.score')}
      </button>
    );
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('missed.title')}</h2>
      </div>
      <div className="card-body stack">
        {items.length === 0 ? (
          <span className="subtle">{t('missed.empty')}</span>
        ) : (
          <ul className={styles.list}>
            {items.map((m) => (
              <li key={m.id} className={styles.row}>
                <span className={cx(styles.dir, m.direction === 'long' ? styles.long : styles.short)}>
                  {m.direction === 'long' ? '▲' : '▼'}
                </span>
                <strong>{m.symbolRoot}</strong>
                {m.occurredAtUtc && <span className="subtle">{f.time(m.occurredAtUtc)}</span>}
                {m.reason && <span className={styles.reason}>{m.reason}</span>}
                <span className="spacer" style={{ flex: 1 }} />
                {cost(m)}
                <button className="btn btn-sm btn-danger" onClick={() => remove.mutate(m.id)} aria-label={t('actions.delete')}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}

        <form className={styles.form} onSubmit={submit}>
          <input
            className={cx('input', styles.sym)}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value)}
            placeholder={t('missed.symbolPlaceholder')}
            aria-label={t('missed.symbol')}
          />
          <select
            className="input"
            value={direction}
            onChange={(e) => setDirection(e.target.value as TradeDirection)}
            aria-label={t('missed.direction')}
          >
            <option value="long">{t('direction.long')}</option>
            <option value="short">{t('direction.short')}</option>
          </select>
          <input
            type="datetime-local"
            className="input"
            value={occurred}
            onChange={(e) => setOccurred(e.target.value)}
            aria-label={t('missed.time')}
          />
          <input
            className={cx('input', styles.reasonInput)}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('missed.reasonPlaceholder')}
            aria-label={t('missed.reason')}
          />
          <button className="btn btn-sm btn-primary" type="submit" disabled={!symbol.trim() || create.isPending}>
            {t('missed.add')}
          </button>
        </form>
      </div>
    </div>
  );
}
