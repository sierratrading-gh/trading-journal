import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { computeBracketPrices, type BracketUnit, type TradeDetailDto } from '@trading-journal/shared';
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
  const [inputMode, setInputMode] = useState<'price' | BracketUnit>('price');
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
    setInputMode('price');
    setStopDraft(stats.manualStopPrice !== null ? String(stats.manualStopPrice) : '');
    setTargetDraft(stats.manualTargetPrice !== null ? String(stats.manualTargetPrice) : '');
    setEditing(true);
  };
  const submit = () => {
    const parse = (s: string): number | null => {
      const v = Number(s.replace(',', '.'));
      return s.trim() !== '' && Number.isFinite(v) ? v : null;
    };
    const rawStop = parse(stopDraft);
    const rawTarget = parse(targetDraft);
    if (inputMode === 'price') {
      save.mutate({ stopPrice: rawStop, targetPrice: rawTarget });
      return;
    }
    const computed = computeBracketPrices({
      avgEntry: stats.avgEntry,
      direction: stats.direction,
      tickSize: stats.tickSize,
      pointValue: stats.pointValue,
      stop: rawStop !== null && rawStop > 0 ? { value: rawStop, unit: inputMode } : null,
      target: rawTarget !== null && rawTarget > 0 ? { value: rawTarget, unit: inputMode } : null,
    });
    save.mutate({
      stopPrice: rawStop !== null ? computed.stopPrice : null,
      targetPrice: rawTarget !== null ? computed.targetPrice : null,
    });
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

        {stats.manualTargetLegs && stats.manualTargetLegs.length > 0 && !editing && (
          <p className="subtle" style={{ marginTop: '0.5rem' }}>
            <strong>{t('risk.scaledTargets')}:</strong>{' '}
            {stats.manualTargetLegs
              .map((l) => `${l.weightPct}% @ ${f.price(l.price)} (${l.value} ${t(`bulkRisk.unit.${l.unit}`)})`)
              .join(' · ')}
          </p>
        )}

        {editing && (
          <div className="row" style={{ marginTop: '0.75rem', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <select
              className="input"
              style={{ width: 'auto' }}
              value={inputMode}
              onChange={(e) => {
                setInputMode(e.target.value as 'price' | BracketUnit);
                setStopDraft('');
                setTargetDraft('');
              }}
            >
              <option value="price">{t('risk.mode.price')}</option>
              <option value="ticks">{t('bulkRisk.unit.ticks')}</option>
              <option value="points">{t('bulkRisk.unit.points')}</option>
              <option value="percent">{t('bulkRisk.unit.percent')}</option>
              <option value="usd">{t('bulkRisk.unit.usd')}</option>
            </select>
            <div className="field field-inline">
              <label>{t('risk.stopLabel')}</label>
              <input
                className="input"
                type="number"
                step={inputMode === 'price' ? stats.tickSize : 'any'}
                value={stopDraft}
                placeholder={inputMode === 'price' ? t('risk.pricePlaceholder') : t(`bulkRisk.unit.${inputMode}`)}
                onChange={(e) => setStopDraft(e.target.value)}
              />
            </div>
            <div className="field field-inline">
              <label>{t('risk.targetLabel')}</label>
              <input
                className="input"
                type="number"
                step={inputMode === 'price' ? stats.tickSize : 'any'}
                value={targetDraft}
                placeholder={inputMode === 'price' ? t('risk.pricePlaceholder') : t(`bulkRisk.unit.${inputMode}`)}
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
