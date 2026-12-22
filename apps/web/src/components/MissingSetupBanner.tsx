import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { useTags } from '../hooks/queries';
import { useMissingSetup } from '../state/MissingSetupContext';
import { useToast } from '../state/ToastContext';
import { DirectionBadge, Pnl } from './values';
import { sortTags } from '../utils/tagGroups';
import styles from './MissingSetupBanner.module.css';

/**
 * Sticky, non-dismissible top banner that appears whenever a live trade closes
 * without a Strategy tag and `settings.cockpit.requireStrategyTag` is enabled.
 * Offers 1-click Strategy tag assignment right in the banner to silence the nag.
 */
export function MissingSetupBanner(): JSX.Element | null {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { pendingTrades, resolveTrade } = useMissingSetup();
  const tagsQuery = useTags();
  const [busyId, setBusyId] = useState<string | null>(null);

  if (pendingTrades.length === 0) return null;

  const strategyTags = sortTags((tagsQuery.data ?? []).filter((tg) => tg.type === 'strategy'));

  const assignTag = async (tradeId: string, strategyTagId: string) => {
    setBusyId(tradeId);
    try {
      await api.bulkSetStrategyTag({
        tradeIds: [tradeId],
        strategyTagId,
        replaceStrategy: true,
      });
      resolveTrade(tradeId);
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['trade', tradeId] });
      void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
      push('success', t('mandatorySetup.assignedToast'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className={styles.banner} role="alert" aria-live="assertive">
      <div className={styles.inner}>
        <div className={styles.header}>
          <span className={styles.badge}>!</span>
          <strong>{t('mandatorySetup.bannerTitle', { count: pendingTrades.length })}</strong>
          <span className={styles.subtitle}>{t('mandatorySetup.bannerSubtitle')}</span>
        </div>

        <div className={styles.list}>
          {pendingTrades.map((tr) => {
            const pnl = tr.netPnl ?? tr.grossPnl;
            const busy = busyId === tr.id;
            return (
              <div key={tr.id} className={styles.row}>
                <div className={styles.meta}>
                  <Link to={`/trades/${tr.id}`} className={styles.symbol}>
                    {tr.contractSymbol}
                  </Link>
                  <DirectionBadge direction={tr.direction} />
                  {pnl !== null && <Pnl value={pnl} currency={tr.currency} />}
                </div>

                <div className={styles.picker}>
                  {strategyTags.length === 0 ? (
                    <Link to="/settings/journaling" className="btn btn-sm">
                      {t('mandatorySetup.createTagCta')}
                    </Link>
                  ) : strategyTags.length <= 6 ? (
                    strategyTags.map((tg) => (
                      <button
                        key={tg.id}
                        type="button"
                        disabled={busy}
                        className={styles.tagBtn}
                        style={tg.color ? { borderColor: tg.color } : undefined}
                        onClick={() => void assignTag(tr.id, tg.id)}
                      >
                        {tg.color && (
                          <span className={styles.dot} style={{ background: tg.color }} aria-hidden="true" />
                        )}
                        {tg.name}
                      </button>
                    ))
                  ) : (
                    <select
                      className="input"
                      disabled={busy}
                      defaultValue=""
                      aria-label={t('mandatorySetup.pickPlaceholder')}
                      onChange={(e) => {
                        if (e.target.value) void assignTag(tr.id, e.target.value);
                      }}
                    >
                      <option value="" disabled>
                        {t('mandatorySetup.pickPlaceholder')}
                      </option>
                      {strategyTags.map((tg) => (
                        <option key={tg.id} value={tg.id}>
                          {tg.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
