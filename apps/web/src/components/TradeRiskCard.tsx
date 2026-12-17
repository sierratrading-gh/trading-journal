import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TradeDetailDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { Dash, MaskedPnl } from './values';

/**
 * The trade's risk plan (R-multiple layer): initial stop/target, planned risk, the
 * realized R and how the exit came about, plus the manual stop/target editor. A
 * trade with no attributable stop shows quiet dashes — trading on mental stops is
 * a normal style here, so absence is presented as "not tracked", never as a
 * warning. Only the stop-widened flag is highlighted (a stop existed AND moved).
 */
export function TradeRiskCard({ trade }: { trade: TradeDetailDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { stats } = trade;

  const [editing, setEditing] = useState(false);
  const [stopDraft, setStopDraft] = useState('');
  const [targetDraft, setTargetDraft] = useState('');

  const save = useMutation({
    mutationFn: (body: { stopPrice: number | null; targetPrice: number | null }) =>
      api.setTradeRisk(trade.id, body),
    onSuccess: (detail) => {
      queryClient.setQueryData(['trade', trade.id], detail);
      // R shows in the trades list — refresh whichever filtered lists are cached.
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      setEditing(false);
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const beginEdit = () => {
    setStopDraft(stats.manualStopPrice !== null ? String(stats.manualStopPrice) : '');
    setTargetDraft(stats.manualTargetPrice !== null ? String(stats.manualTargetPrice) : '');
    setEditing(true);
  };
  const submit = () => {
    const parse = (s: string): number | null => {
      const v = Number(s.replace(',', '.'));
      return s.trim() !== '' && Number.isFinite(v) ? v : null;
    };
    save.mutate({ stopPrice: parse(stopDraft), targetPrice: parse(targetDraft) });
  };

  const rClass = (r: number): string | undefined =>
    r > 0 ? 'pnl-positive' : r < 0 ? 'pnl-negative' : undefined;

  return (
    <div className="card" data-tour="trade-risk">
      <div className="card-header">
        <h2>{t('risk.title')}</h2>
        {stats.riskSource !== null && (
          <span className="badge">{t(`risk.source.${stats.riskSource}`)}</span>
        )}
        {stats.stopWidened && (
          <span
            className="badge badge-warning"
            title={
              stats.maxRiskPoints !== null
                ? t('risk.widenedTitle', { points: f.number(stats.maxRiskPoints) })
                : undefined
            }
          >
            {t('risk.widened')}
          </span>
        )}
        <div className="spacer" style={{ flex: 1 }} />
        {!editing && (
          <button className="btn btn-sm" onClick={beginEdit}>
            {stats.manualStopPrice !== null || stats.manualTargetPrice !== null
              ? t('risk.editManual')
              : t('risk.setManual')}
          </button>
        )}
      </div>
      <div className="card-body">
        <div className="stat-grid">
          <RiskStat
            label={t('risk.initialStop')}
            value={stats.initialStopPrice !== null ? f.price(stats.initialStopPrice) : null}
          />
          <RiskStat
            label={t('risk.initialTarget')}
            value={stats.initialTargetPrice !== null ? f.price(stats.initialTargetPrice) : null}
          />
          <RiskStat
            label={t('risk.initialRisk')}
            node={
              stats.initialRiskPoints !== null && stats.initialRiskUsd !== null ? (
                <MaskedPnl>{`${f.number(stats.initialRiskPoints)} · ${f.currency(stats.initialRiskUsd, stats.currency)}`}</MaskedPnl>
              ) : undefined
            }
          />
          <RiskStat
            label={t('risk.rMultiple')}
            node={
              stats.rMultiple !== null ? (
                <span className={rClass(stats.rMultiple)}>{f.signed(stats.rMultiple)}R</span>
              ) : undefined
            }
          />
          <RiskStat
            label={t('risk.exitType')}
            value={stats.exitType !== null ? t(`risk.exit.${stats.exitType}`) : null}
          />
        </div>

        {stats.riskSource === null && !editing && (
          <p className="subtle">{t('risk.noneHint')}</p>
        )}

        {/* The estimate has no stop price to show, so say plainly where its R came from. */}
        {stats.riskSource === 'estimated' && !editing && (
          <p className="subtle">{t('risk.estimatedHint')}</p>
        )}

        {editing && (
          <div className="row" style={{ marginTop: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div className="field field-inline">
              <label>{t('risk.stopLabel')}</label>
              <input
                className="input"
                type="number"
                step={stats.tickSize}
                value={stopDraft}
                placeholder={t('risk.pricePlaceholder')}
                onChange={(e) => setStopDraft(e.target.value)}
              />
            </div>
            <div className="field field-inline">
              <label>{t('risk.targetLabel')}</label>
              <input
                className="input"
                type="number"
                step={stats.tickSize}
                value={targetDraft}
                placeholder={t('risk.pricePlaceholder')}
                onChange={(e) => setTargetDraft(e.target.value)}
              />
            </div>
            <button className="btn btn-sm btn-primary" disabled={save.isPending} onClick={submit}>
              {t('actions.save')}
            </button>
            <button className="btn btn-sm" disabled={save.isPending} onClick={() => setEditing(false)}>
              {t('actions.cancel')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function RiskStat({ label, value, node }: { label: string; value?: string | null; node?: JSX.Element }): JSX.Element {
  return (
    <div className="stat">
      <span className="label">{label}</span>
      <span className="value">{node ?? (value ?? <Dash />)}</span>
    </div>
  );
}
