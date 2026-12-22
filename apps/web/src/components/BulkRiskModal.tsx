import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  computeBracketPrices,
  type BracketUnit,
  type BulkRiskOverwriteMode,
  type BulkSetTradeRiskDto,
  type ScaledTargetLegInput,
  type TargetUnit,
  type TradeListItemDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';
import { DirectionBadge } from './values';
import styles from './BulkRiskModal.module.css';

interface Props {
  trades: TradeListItemDto[];
  onClose: () => void;
  onApplied: () => void;
}

type StopAction = 'leave' | 'set' | 'clear';
type TargetAction = 'leave' | 'set_fixed' | 'set_scaled' | 'clear';

interface DraftScaledLeg {
  id: number;
  weight: string;
  value: string;
  unit: TargetUnit;
}

const STOP_UNITS: BracketUnit[] = ['ticks', 'points', 'percent', 'usd'];
const TARGET_UNITS: TargetUnit[] = ['ticks', 'points', 'percent', 'usd', 'r'];

export function BulkRiskModal({ trades, onClose, onApplied }: Props): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const [stopAction, setStopAction] = useState<StopAction>('set');
  const [stopValue, setStopValue] = useState('12');
  const [stopUnit, setStopUnit] = useState<BracketUnit>('ticks');

  const [targetAction, setTargetAction] = useState<TargetAction>('set_fixed');
  const [targetValue, setTargetValue] = useState('24');
  const [targetUnit, setTargetUnit] = useState<TargetUnit>('ticks');

  const [scaledLegs, setScaledLegs] = useState<DraftScaledLeg[]>([
    { id: 1, weight: '50', value: '12', unit: 'ticks' },
    { id: 2, weight: '50', value: '24', unit: 'ticks' },
  ]);

  const [overwriteMode, setOverwriteMode] = useState<BulkRiskOverwriteMode>('missing_only');
  const [overrides, setOverrides] = useState<
    Record<string, { stopPrice?: string; targetPrice?: string }>
  >({});

  const parsedStopVal = Number(stopValue.replace(',', '.'));
  const parsedTargetVal = Number(targetValue.replace(',', '.'));

  const parsedScaledLegs: ScaledTargetLegInput[] = useMemo(
    () =>
      scaledLegs
        .map((l) => ({
          weight: Number(l.weight.replace(',', '.')),
          value: Number(l.value.replace(',', '.')),
          unit: l.unit,
        }))
        .filter((l) => Number.isFinite(l.weight) && l.weight > 0 && Number.isFinite(l.value) && l.value > 0),
    [scaledLegs],
  );

  const distinctRoots = useMemo(
    () => [...new Set(trades.map((tr) => tr.symbolRoot))],
    [trades],
  );

  const canWrite = (existing: number | null | undefined, riskSource: TradeListItemDto['riskSource']): boolean => {
    if (overwriteMode === 'overwrite_all') return true;
    if (overwriteMode === 'overwrite_non_manual') return riskSource !== 'manual';
    return existing === null || existing === undefined;
  };

  const previews = useMemo(() => {
    return trades.map((tr) => {
      const tickSize = tr.tickSize ?? 0.25;
      const pointValue = tr.pointValue ?? 1;
      const existingStopDist =
        tr.initialStopPrice != null ? Math.abs(tr.avgEntry - tr.initialStopPrice) : null;

      const computed = computeBracketPrices({
        avgEntry: tr.avgEntry,
        direction: tr.direction,
        tickSize,
        pointValue,
        stop:
          stopAction === 'set' && Number.isFinite(parsedStopVal) && parsedStopVal > 0
            ? { value: parsedStopVal, unit: stopUnit }
            : null,
        existingStopDistancePoints: existingStopDist,
        target:
          targetAction === 'set_fixed' && Number.isFinite(parsedTargetVal) && parsedTargetVal > 0
            ? { value: parsedTargetVal, unit: targetUnit }
            : null,
        scaledTargets: targetAction === 'set_scaled' ? parsedScaledLegs : null,
      });

      const ov = overrides[tr.id];
      let nextStop: number | null | undefined = tr.initialStopPrice ?? null;
      let stopWillChange = false;
      if (ov?.stopPrice !== undefined) {
        const n = Number(ov.stopPrice.replace(',', '.'));
        nextStop = ov.stopPrice.trim() !== '' && Number.isFinite(n) ? n : null;
        stopWillChange = true;
      } else if (stopAction === 'clear') {
        nextStop = null;
        stopWillChange = true;
      } else if (stopAction === 'set' && computed.stopPrice !== null) {
        if (canWrite(tr.initialStopPrice, tr.riskSource)) {
          nextStop = computed.stopPrice;
          stopWillChange = true;
        }
      }

      let nextTarget: number | null | undefined = tr.initialTargetPrice ?? null;
      let targetWillChange = false;
      if (ov?.targetPrice !== undefined) {
        const n = Number(ov.targetPrice.replace(',', '.'));
        nextTarget = ov.targetPrice.trim() !== '' && Number.isFinite(n) ? n : null;
        targetWillChange = true;
      } else if (targetAction === 'clear') {
        nextTarget = null;
        targetWillChange = true;
      } else if (
        (targetAction === 'set_fixed' || targetAction === 'set_scaled') &&
        computed.targetPrice !== null
      ) {
        if (canWrite(tr.initialTargetPrice, tr.riskSource)) {
          nextTarget = computed.targetPrice;
          targetWillChange = true;
        }
      }

      const riskUsd =
        nextStop != null ? Math.abs(tr.avgEntry - nextStop) * tr.qtyTotal * pointValue : null;
      const pnl = tr.netPnl ?? tr.grossPnl;
      const estR =
        tr.status === 'closed' && riskUsd && riskUsd > 0 && pnl !== null ? pnl / riskUsd : null;

      return {
        trade: tr,
        nextStop,
        nextTarget,
        stopWillChange,
        targetWillChange,
        riskUsd,
        estR,
      };
    });
  }, [
    trades,
    stopAction,
    parsedStopVal,
    stopUnit,
    targetAction,
    parsedTargetVal,
    targetUnit,
    parsedScaledLegs,
    overwriteMode,
    overrides,
  ]);

  const applyMutation = useMutation({
    mutationFn: () => {
      const cleanOverrides: BulkSetTradeRiskDto['overrides'] = {};
      for (const [id, ov] of Object.entries(overrides)) {
        const entry: { stopPrice?: number | null; targetPrice?: number | null } = {};
        if (ov.stopPrice !== undefined) {
          const n = Number(ov.stopPrice.replace(',', '.'));
          entry.stopPrice = ov.stopPrice.trim() !== '' && Number.isFinite(n) ? n : null;
        }
        if (ov.targetPrice !== undefined) {
          const n = Number(ov.targetPrice.replace(',', '.'));
          entry.targetPrice = ov.targetPrice.trim() !== '' && Number.isFinite(n) ? n : null;
        }
        if (entry.stopPrice !== undefined || entry.targetPrice !== undefined) {
          cleanOverrides[id] = entry;
        }
      }

      const body: BulkSetTradeRiskDto = {
        tradeIds: trades.map((tr) => tr.id),
        stopAction,
        ...(stopAction === 'set' && Number.isFinite(parsedStopVal) && parsedStopVal > 0
          ? { stop: { value: parsedStopVal, unit: stopUnit } }
          : {}),
        targetAction,
        ...(targetAction === 'set_fixed' && Number.isFinite(parsedTargetVal) && parsedTargetVal > 0
          ? { target: { value: parsedTargetVal, unit: targetUnit } }
          : {}),
        ...(targetAction === 'set_scaled' ? { targetLegs: parsedScaledLegs } : {}),
        overwriteMode,
        ...(Object.keys(cleanOverrides).length > 0 ? { overrides: cleanOverrides } : {}),
      };
      return api.bulkSetTradeRisk(body);
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['trade'] });
      void queryClient.invalidateQueries({ queryKey: ['analyticsSummary'] });
      void queryClient.invalidateQueries({ queryKey: ['analyticsBreakdown'] });
      push(
        'success',
        t('bulkRisk.appliedToast', { updated: res.updatedCount, skipped: res.skippedCount }),
      );
      onApplied();
      onClose();
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const addScaledLeg = () => {
    setScaledLegs((prev) => [
      ...prev,
      { id: Date.now(), weight: '25', value: '30', unit: 'ticks' },
    ]);
  };

  const willTouchCount = previews.filter((p) => p.stopWillChange || p.targetWillChange).length;

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label={t('bulkRisk.title')}>
      <div className={styles.modal}>
        <div className={styles.header}>
          <div>
            <h2>{t('bulkRisk.title')}</h2>
            <p className="subtle">{t('bulkRisk.subtitle', { count: trades.length })}</p>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className={styles.body}>
          {distinctRoots.length > 1 && (stopUnit === 'ticks' || stopUnit === 'points' || targetUnit === 'ticks' || targetUnit === 'points') && (
            <div className={styles.warning}>
              {t('bulkRisk.mixedInstrumentsWarning', { symbols: distinctRoots.join(', ') })}
            </div>
          )}

          <div className={styles.grid}>
            {/* Stop Loss Leg */}
            <div className={styles.section}>
              <h3>{t('bulkRisk.stopSection')}</h3>
              <div className="segmented">
                {(['set', 'leave', 'clear'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={stopAction === m ? 'active' : ''}
                    onClick={() => setStopAction(m)}
                  >
                    {t(`bulkRisk.action.${m}`)}
                  </button>
                ))}
              </div>
              {stopAction === 'set' && (
                <div className={styles.inputRow}>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="input"
                    value={stopValue}
                    onChange={(e) => setStopValue(e.target.value)}
                    aria-label={t('bulkRisk.stopDistance')}
                  />
                  <select
                    className="input"
                    value={stopUnit}
                    onChange={(e) => setStopUnit(e.target.value as BracketUnit)}
                  >
                    {STOP_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {t(`bulkRisk.unit.${u}`)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Take Profit Leg */}
            <div className={styles.section}>
              <h3>{t('bulkRisk.targetSection')}</h3>
              <div className="segmented">
                {(['set_fixed', 'set_scaled', 'leave', 'clear'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={targetAction === m ? 'active' : ''}
                    onClick={() => setTargetAction(m)}
                  >
                    {t(`bulkRisk.targetAction.${m}`)}
                  </button>
                ))}
              </div>

              {targetAction === 'set_fixed' && (
                <div className={styles.inputRow}>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    className="input"
                    value={targetValue}
                    onChange={(e) => setTargetValue(e.target.value)}
                    aria-label={t('bulkRisk.targetDistance')}
                  />
                  <select
                    className="input"
                    value={targetUnit}
                    onChange={(e) => setTargetUnit(e.target.value as TargetUnit)}
                  >
                    {TARGET_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {t(`bulkRisk.unit.${u}`)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {targetAction === 'set_scaled' && (
                <div className={styles.scaledWrap}>
                  {scaledLegs.map((leg, idx) => (
                    <div key={leg.id} className={styles.scaledRow}>
                      <input
                        type="number"
                        min="1"
                        step="any"
                        className="input"
                        style={{ width: '76px' }}
                        value={leg.weight}
                        placeholder="%"
                        title={t('bulkRisk.weightLabel')}
                        onChange={(e) =>
                          setScaledLegs((prev) =>
                            prev.map((x) => (x.id === leg.id ? { ...x, weight: e.target.value } : x)),
                          )
                        }
                      />
                      <span className="subtle">@</span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        className="input"
                        style={{ width: '88px' }}
                        value={leg.value}
                        onChange={(e) =>
                          setScaledLegs((prev) =>
                            prev.map((x) => (x.id === leg.id ? { ...x, value: e.target.value } : x)),
                          )
                        }
                      />
                      <select
                        className="input"
                        value={leg.unit}
                        onChange={(e) =>
                          setScaledLegs((prev) =>
                            prev.map((x) =>
                              x.id === leg.id ? { ...x, unit: e.target.value as TargetUnit } : x,
                            ),
                          )
                        }
                      >
                        {TARGET_UNITS.map((u) => (
                          <option key={u} value={u}>
                            {t(`bulkRisk.unit.${u}`)}
                          </option>
                        ))}
                      </select>
                      {scaledLegs.length > 1 && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setScaledLegs((prev) => prev.filter((x) => x.id !== leg.id))
                          }
                          aria-label={t('actions.delete')}
                        >
                          ✕
                        </button>
                      )}
                      {idx === 0 && <span className="subtle" style={{ fontSize: '0.75rem' }}>{t('bulkRisk.weightHint')}</span>}
                    </div>
                  ))}
                  <button type="button" className="btn btn-sm" onClick={addScaledLeg}>
                    + {t('bulkRisk.addTargetLeg')}
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className={styles.overwriteRow}>
            <label htmlFor="bulk-overwrite">{t('bulkRisk.overwriteLabel')}</label>
            <select
              id="bulk-overwrite"
              className="input"
              value={overwriteMode}
              onChange={(e) => setOverwriteMode(e.target.value as BulkRiskOverwriteMode)}
            >
              <option value="missing_only">{t('bulkRisk.overwrite.missing_only')}</option>
              <option value="overwrite_non_manual">{t('bulkRisk.overwrite.overwrite_non_manual')}</option>
              <option value="overwrite_all">{t('bulkRisk.overwrite.overwrite_all')}</option>
            </select>
          </div>

          {/* Live Preview & Inline Outlier Tweak Table */}
          <div className={styles.previewWrap}>
            <div className={styles.previewHeader}>
              <strong>{t('bulkRisk.previewTitle')}</strong>
              <span className="subtle">{t('bulkRisk.previewHint')}</span>
            </div>
            <div className="table-wrap" style={{ maxHeight: '260px', overflowY: 'auto' }}>
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('trades.col.contract')}</th>
                    <th>{t('trades.col.direction')}</th>
                    <th className="num">{t('trades.col.avgEntry')}</th>
                    <th className="num">{t('risk.initialStop')}</th>
                    <th className="num">{t('risk.initialTarget')}</th>
                    <th className="num">{t('risk.initialRisk')}</th>
                    <th className="num">{t('trades.col.r')}</th>
                  </tr>
                </thead>
                <tbody>
                  {previews.map((p) => {
                    const tr = p.trade;
                    const ov = overrides[tr.id];
                    return (
                      <tr key={tr.id}>
                        <td>{tr.contractSymbol}</td>
                        <td>
                          <DirectionBadge direction={tr.direction} />
                        </td>
                        <td className="num">{f.price(tr.avgEntry)}</td>
                        <td className="num">
                          <input
                            type="number"
                            step={tr.tickSize ?? 0.25}
                            className={styles.cellInput}
                            value={
                              ov?.stopPrice !== undefined
                                ? ov.stopPrice
                                : p.nextStop != null
                                  ? String(p.nextStop)
                                  : ''
                            }
                            placeholder="—"
                            onChange={(e) =>
                              setOverrides((prev) => ({
                                ...prev,
                                [tr.id]: { ...prev[tr.id], stopPrice: e.target.value },
                              }))
                            }
                          />
                        </td>
                        <td className="num">
                          <input
                            type="number"
                            step={tr.tickSize ?? 0.25}
                            className={styles.cellInput}
                            value={
                              ov?.targetPrice !== undefined
                                ? ov.targetPrice
                                : p.nextTarget != null
                                  ? String(p.nextTarget)
                                  : ''
                            }
                            placeholder="—"
                            onChange={(e) =>
                              setOverrides((prev) => ({
                                ...prev,
                                [tr.id]: { ...prev[tr.id], targetPrice: e.target.value },
                              }))
                            }
                          />
                        </td>
                        <td className="num">
                          {p.riskUsd !== null ? f.currency(p.riskUsd, tr.currency) : '—'}
                        </td>
                        <td className="num">
                          {p.estR !== null ? `${f.signed(p.estR)}R` : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className={styles.footer}>
          <span className="subtle">
            {t('bulkRisk.summaryCount', { count: willTouchCount, total: trades.length })}
          </span>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={applyMutation.isPending}>
            {t('actions.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={applyMutation.isPending || willTouchCount === 0}
            onClick={() => applyMutation.mutate()}
          >
            {t('bulkRisk.applyBtn', { count: willTouchCount })}
          </button>
        </div>
      </div>
    </div>
  );
}
