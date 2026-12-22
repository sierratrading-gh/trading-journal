import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ASSET_CLASSES, type AssetClass, type Side } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useAccounts } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useToast } from '../state/ToastContext';

interface LegDraft {
  side: Side;
  qty: string;
  price: string;
  localDateTime: string;
}

function nowLocalInputValue(offsetMin = 0): string {
  const d = new Date(Date.now() + offsetMin * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface ManualTradeModalProps {
  open: boolean;
  onClose: () => void;
}

export function ManualTradeModal({ open, onClose }: ManualTradeModalProps): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const accountsQuery = useAccounts();
  const existingAccounts = accountsQuery.data ?? [];

  const [accountMode, setAccountMode] = useState<'existing' | 'new'>('new');
  const [selectedAccount, setSelectedAccount] = useState('');
  const [newAccount, setNewAccount] = useState('MANUAL');
  const [symbol, setSymbol] = useState('');
  const [assetClass, setAssetClass] = useState<AssetClass>('futures');
  const [legs, setLegs] = useState<LegDraft[]>([
    { side: 'buy', qty: '1', price: '', localDateTime: nowLocalInputValue(-5) },
    { side: 'sell', qty: '1', price: '', localDateTime: nowLocalInputValue(0) },
  ]);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (existingAccounts.length > 0 && !selectedAccount) {
      setAccountMode('existing');
      setSelectedAccount(existingAccounts[0]!.identifier);
    }
    setLegs([
      { side: 'buy', qty: '1', price: '', localDateTime: nowLocalInputValue(-5) },
      { side: 'sell', qty: '1', price: '', localDateTime: nowLocalInputValue(0) },
    ]);
    setNotes('');
  }, [open, existingAccounts.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const accountIdentifier =
    accountMode === 'existing' && selectedAccount ? selectedAccount : newAccount.trim();

  const updateLeg = (idx: number, patch: Partial<LegDraft>): void => {
    setLegs((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const addLeg = (): void => {
    const last = legs[legs.length - 1];
    setLegs((prev) => [
      ...prev,
      {
        side: last?.side === 'buy' ? 'sell' : 'buy',
        qty: last?.qty ?? '1',
        price: '',
        localDateTime: nowLocalInputValue(0),
      },
    ]);
  };

  const removeLeg = (idx: number): void => {
    setLegs((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  };

  const canSubmit =
    Boolean(accountIdentifier) &&
    Boolean(symbol.trim()) &&
    legs.length > 0 &&
    legs.every((l) => Number(l.qty) > 0 && Number(l.price) > 0 && Boolean(l.localDateTime));

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!canSubmit) return;
    setSaving(true);
    try {
      const payloadLegs = legs.map((l) => {
        const dt = new Date(l.localDateTime);
        return {
          side: l.side,
          qty: Number(l.qty),
          price: Number(l.price),
          execTimeUtc: dt.toISOString(),
        };
      });
      await api.createManualTrade({
        accountIdentifier,
        contractSymbol: symbol.trim().toUpperCase(),
        assetClass,
        legs: payloadLegs,
        notes: notes.trim() || undefined,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['trades'] }),
        queryClient.invalidateQueries({ queryKey: ['cockpit'] }),
        queryClient.invalidateQueries({ queryKey: ['accounts'] }),
        queryClient.invalidateQueries({ queryKey: ['calendarMonth'] }),
        queryClient.invalidateQueries({ queryKey: ['calendarDay'] }),
      ]);
      push('success', t('manualTrade.saved'));
      onClose();
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('manualTrade.title')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0, 0, 0, 0.55)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '90vh',
          overflowY: 'auto',
          margin: 0,
        }}
      >
        <div className="card-header">
          <h2>{t('manualTrade.title')}</h2>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" onClick={onClose} disabled={saving}>
            {t('common.close')}
          </button>
        </div>

        <form className="card-body stack" onSubmit={(e) => void handleSubmit(e)}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <div className="field" style={{ minWidth: 0 }}>
              <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                <label style={{ margin: 0 }}>{t('manualTrade.account')}</label>
                {existingAccounts.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{ padding: '1px 6px', fontSize: '0.75rem', lineHeight: 1.3 }}
                    onClick={() => setAccountMode(accountMode === 'existing' ? 'new' : 'existing')}
                  >
                    {accountMode === 'existing' ? `+ ${t('actions.new', { defaultValue: 'New' })}` : t('manualTrade.existing')}
                  </button>
                )}
              </div>
              {existingAccounts.length > 0 && accountMode === 'existing' ? (
                <select
                  className="input"
                  style={{ width: '100%', minWidth: 0 }}
                  value={selectedAccount}
                  onChange={(e) => setSelectedAccount(e.target.value)}
                >
                  {existingAccounts.map((a) => (
                    <option key={a.id} value={a.identifier}>
                      {a.identifier}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input"
                  style={{ width: '100%', minWidth: 0 }}
                  value={newAccount}
                  onChange={(e) => setNewAccount(e.target.value)}
                  placeholder="MANUAL"
                />
              )}
            </div>

            <div className="field" style={{ minWidth: 0 }}>
              <label htmlFor="mt-symbol">{t('manualTrade.symbol')}</label>
              <input
                id="mt-symbol"
                className="input"
                style={{ width: '100%', minWidth: 0 }}
                value={symbol}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder="MESM6 / AAPL / BTCUSDT"
                required
              />
            </div>

            <div className="field" style={{ minWidth: 0 }}>
              <label htmlFor="mt-asset">{t('manualTrade.assetClass')}</label>
              <select
                id="mt-asset"
                className="input"
                style={{ width: '100%', minWidth: 0 }}
                value={assetClass}
                onChange={(e) => setAssetClass(e.target.value as AssetClass)}
              >
                {ASSET_CLASSES.map((c) => (
                  <option key={c} value={c}>
                    {c.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="stack" style={{ gap: '8px' }}>
            <div className="row" style={{ alignItems: 'center' }}>
              <strong style={{ fontSize: '0.88rem' }}>{t('manualTrade.legs')}</strong>
              <span className="spacer" />
              <button type="button" className="btn btn-sm" onClick={addLeg}>
                {t('manualTrade.addLeg')}
              </button>
            </div>

            {legs.map((leg, idx) => (
              <div
                key={idx}
                style={{
                  display: 'grid',
                  gridTemplateColumns: '95px 80px 110px 1fr auto',
                  gap: '8px',
                  alignItems: 'center',
                }}
              >
                <select
                  className="input"
                  value={leg.side}
                  onChange={(e) => updateLeg(idx, { side: e.target.value as Side })}
                >
                  <option value="buy">Buy</option>
                  <option value="sell">Sell</option>
                </select>
                <input
                  type="number"
                  step="any"
                  min="0"
                  className="input"
                  placeholder="Qty"
                  value={leg.qty}
                  onChange={(e) => updateLeg(idx, { qty: e.target.value })}
                />
                <input
                  type="number"
                  step="any"
                  min="0"
                  className="input"
                  placeholder="Price"
                  value={leg.price}
                  onChange={(e) => updateLeg(idx, { price: e.target.value })}
                />
                <input
                  type="datetime-local"
                  className="input"
                  value={leg.localDateTime}
                  onChange={(e) => updateLeg(idx, { localDateTime: e.target.value })}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={legs.length <= 1}
                  onClick={() => removeLeg(idx)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>

          <div className="field">
            <label htmlFor="mt-notes">{t('manualTrade.notes')}</label>
            <textarea
              id="mt-notes"
              className="input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t('manualTrade.notesPlaceholder')}
            />
          </div>

          <div className="row" style={{ gap: '8px', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-sm" onClick={onClose} disabled={saving}>
              {t('actions.cancel')}
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={!canSubmit || saving}>
              {saving ? t('common.loading') : t('manualTrade.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
