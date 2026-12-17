import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AccountDto,
  type CommissionProfileDto,
  type CommissionRateDto,
  type UpdateAccountCockpitDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useAccounts, useCommissionProfiles, useInstruments } from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useSettings } from '../../state/SettingsContext';
import { usePrivacy } from '../../state/PrivacyContext';
import { useToast } from '../../state/ToastContext';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import styles from './AccountsTab.module.css';
import { InfoTip } from '../../components/InfoTip';

export function AccountsTab(): JSX.Element {
  return (
    <div className="stack">
      <CommissionProfilesSection />
      <AccountsSection />
    </div>
  );
}

function AccountsSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { settings } = useSettings();
  const { maskAccount } = usePrivacy();
  const accounts = useAccounts();
  const profiles = useCommissionProfiles();
  const profilesById = new Map((profiles.data ?? []).map((p) => [p.id, p]));

  // Per-account Cockpit config (daily stop + alert mute). Returns the refreshed list.
  const updateCockpit = useMutation({
    mutationFn: (vars: { accountId: string; body: UpdateAccountCockpitDto }) =>
      api.updateAccountCockpit(vars.accountId, vars.body),
    onSuccess: (list) => queryClient.setQueryData(['accounts'], list),
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });
  const saveCockpit = (accountId: string, body: UpdateAccountCockpitDto): void =>
    updateCockpit.mutate({ accountId, body });

  // Placeholder shown in the per-account stop input — the global default, or "no stop".
  const defaultStopLabel =
    settings.cockpit.defaultDailyMaxLossUsd != null
      ? String(settings.cockpit.defaultDailyMaxLossUsd)
      : t('accounts.cockpit.noStop');
  // Same for the per-open-position risk cap (SierraChart enforcer).
  const defaultRiskLabel =
    settings.cockpit.defaultMaxOpenPositionRiskUsd != null
      ? String(settings.cockpit.defaultMaxOpenPositionRiskUsd)
      : t('accounts.cockpit.noStop');
  // Same for the per-account contract cap (SierraChart enforcer).
  const defaultContractsLabel =
    settings.cockpit.defaultMaxContracts != null
      ? String(settings.cockpit.defaultMaxContracts)
      : t('accounts.cockpit.noCap');

  // Symbol roots the account has traded but its profile has no rate for (gross-only).
  const missingRatesFor = (profileId: string | null, tradedRoots: string[]): string[] => {
    if (!profileId) return [];
    const profile = profilesById.get(profileId);
    if (!profile) return [];
    const covered = new Set(profile.rates.map((r) => r.symbolRoot));
    return tradedRoots.filter((r) => !covered.has(r));
  };

  const assign = useMutation({
    mutationFn: (vars: { accountId: string; profileId: string | null }) =>
      api.assignCommissionProfile(vars.accountId, vars.profileId),
    onSuccess: () => {
      // A profile change re-derives net P/L for the account's trades.
      for (const key of ['accounts', 'trades', 'trade', 'calendarMonth', 'calendarDay']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.removeAccountData(id),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const removeAll = useMutation({
    mutationFn: () => api.removeAllAccountData(),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const total = accounts.data?.length ?? 0;
  const confirmRemoveAll = () => {
    if (window.confirm(t('accounts.confirmRemoveAll'))) removeAll.mutate();
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('accounts.title')} <InfoTip k="info.settings.accounts" /></h2>
        {total > 0 && (
          <>
            <span className="spacer" />
            <button className="btn btn-sm btn-danger" onClick={confirmRemoveAll} disabled={removeAll.isPending}>
              {t('actions.deleteAll')}
            </button>
          </>
        )}
      </div>
      <div className="card-body">
        {!accounts.data || accounts.data.length === 0 ? (
          <EmptyState message={t('accounts.empty')} />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>{t('accounts.col.identifier')}</th>
                  <th className="num">{t('accounts.col.trades')}</th>
                  <th className="num">{t('accounts.col.executions')}</th>
                  <th>{t('accounts.col.commissionProfile')}</th>
                  <th className="num">{t('accounts.col.dailyStop')}</th>
                  <th className="num">{t('accounts.col.positionRisk')}</th>
                  <th className="num">{t('accounts.col.maxContracts')}</th>
                  <th>{t('accounts.col.muteAlerts')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {accounts.data.map((a) => {
                  const missing = missingRatesFor(a.commissionProfileId, a.tradedSymbolRoots);
                  return (
                    <tr key={a.id}>
                      <td>{maskAccount(a.identifier)}</td>
                      <td className="num">{a.tradeCount}</td>
                      <td className="num">{a.executionCount}</td>
                      <td>
                        <div className={styles.accountProfile}>
                          <select
                            className="input"
                            value={a.commissionProfileId ?? ''}
                            disabled={assign.isPending || (profiles.data?.length ?? 0) === 0}
                            onChange={(e) =>
                              assign.mutate({ accountId: a.id, profileId: e.target.value || null })
                            }
                          >
                            <option value="">{t('accounts.profile.none')}</option>
                            {(profiles.data ?? []).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          {missing.length > 0 && (
                            <span
                              className="badge badge-warning"
                              title={t('accounts.profile.missingTitle', { symbols: missing.join(', ') })}
                            >
                              {t('accounts.profile.missing', { count: missing.length })}
                            </span>
                          )}
                        </div>
                      </td>
                      <AccountCockpitCells
                        account={a}
                        defaultStopLabel={defaultStopLabel}
                        defaultRiskLabel={defaultRiskLabel}
                        defaultContractsLabel={defaultContractsLabel}
                        saving={updateCockpit.isPending}
                        onSave={saveCockpit}
                      />
                      <td>
                        <button
                          className="btn btn-sm btn-danger"
                          disabled={remove.isPending}
                          onClick={() => {
                            if (window.confirm(t('accounts.confirmRemove', { account: maskAccount(a.identifier) })))
                              remove.mutate(a.id);
                          }}
                        >
                          {t('actions.removeData')}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The Cockpit-config cells for one account row: a self-imposed daily loss stop, a
 * per-open-position risk cap (both blank ⇒ inherit the global default), and a mute
 * toggle for this account's alerts. The numeric cells edit locally and commit on
 * blur/Enter to avoid a request per keystroke.
 */
function AccountCockpitCells({
  account,
  defaultStopLabel,
  defaultRiskLabel,
  defaultContractsLabel,
  saving,
  onSave,
}: {
  account: AccountDto;
  defaultStopLabel: string;
  defaultRiskLabel: string;
  defaultContractsLabel: string;
  saving: boolean;
  onSave: (accountId: string, body: UpdateAccountCockpitDto) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [stop, setStop] = useState<string>(account.dailyMaxLossUsd?.toString() ?? '');
  const [risk, setRisk] = useState<string>(account.maxOpenPositionRiskUsd?.toString() ?? '');
  const [contracts, setContracts] = useState<string>(account.maxContracts?.toString() ?? '');

  // Re-sync from the server copy after a save (or an external change).
  useEffect(() => setStop(account.dailyMaxLossUsd?.toString() ?? ''), [account.dailyMaxLossUsd]);
  useEffect(
    () => setRisk(account.maxOpenPositionRiskUsd?.toString() ?? ''),
    [account.maxOpenPositionRiskUsd],
  );
  useEffect(() => setContracts(account.maxContracts?.toString() ?? ''), [account.maxContracts]);

  const commitStop = (): void => {
    const trimmed = stop.trim();
    const next = trimmed === '' ? null : Math.max(0, Number(trimmed));
    if (next !== null && Number.isNaN(next)) return; // ignore unparseable input
    if (next === (account.dailyMaxLossUsd ?? null)) return; // unchanged
    onSave(account.id, { dailyMaxLossUsd: next });
  };

  const commitRisk = (): void => {
    const trimmed = risk.trim();
    const next = trimmed === '' ? null : Math.max(0, Number(trimmed));
    if (next !== null && Number.isNaN(next)) return; // ignore unparseable input
    if (next === (account.maxOpenPositionRiskUsd ?? null)) return; // unchanged
    onSave(account.id, { maxOpenPositionRiskUsd: next });
  };

  const commitContracts = (): void => {
    const trimmed = contracts.trim();
    const next = trimmed === '' ? null : Math.max(1, Math.floor(Number(trimmed)));
    if (next !== null && Number.isNaN(next)) return; // ignore unparseable input
    if (next === (account.maxContracts ?? null)) return; // unchanged
    onSave(account.id, { maxContracts: next });
  };

  const blurOnEnter = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
  };

  return (
    <>
      <td className="num">
        <input
          type="number"
          min="0"
          step="50"
          className={`input ${styles.cockpitStop}`}
          placeholder={defaultStopLabel}
          value={stop}
          disabled={saving}
          onChange={(e) => setStop(e.target.value)}
          onBlur={commitStop}
          onKeyDown={blurOnEnter}
        />
      </td>
      <td className="num">
        <input
          type="number"
          min="0"
          step="25"
          className={`input ${styles.cockpitStop}`}
          placeholder={defaultRiskLabel}
          value={risk}
          disabled={saving}
          onChange={(e) => setRisk(e.target.value)}
          onBlur={commitRisk}
          onKeyDown={blurOnEnter}
        />
      </td>
      <td className="num">
        <input
          type="number"
          min="1"
          step="1"
          className={`input ${styles.cockpitStop}`}
          placeholder={defaultContractsLabel}
          value={contracts}
          disabled={saving}
          onChange={(e) => setContracts(e.target.value)}
          onBlur={commitContracts}
          onKeyDown={blurOnEnter}
        />
      </td>
      <td>
        <input
          type="checkbox"
          checked={account.cockpitAlertsMuted}
          disabled={saving}
          aria-label={t('accounts.col.muteAlerts')}
          onChange={(e) => onSave(account.id, { cockpitAlertsMuted: e.target.checked })}
        />
      </td>
    </>
  );
}

const newRateRow = (symbolRoot: string): CommissionRateDto => ({ symbolRoot, commission: 0, fee: 0 });

function CommissionProfilesSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const profiles = useCommissionProfiles();

  const [name, setName] = useState('');

  const create = useMutation({
    mutationFn: () => api.createCommissionProfile(name.trim()),
    onSuccess: () => {
      setName('');
      void queryClient.invalidateQueries({ queryKey: ['commissionProfiles'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const items = profiles.data ?? [];

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('commissions.title')} <InfoTip k="info.settings.commissions" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('commissions.subtitle')}</p>
        {profiles.isLoading ? (
          <LoadingState />
        ) : profiles.isError ? (
          <ErrorState onRetry={() => void profiles.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState compact message={t('commissions.empty')} />
        ) : (
          items.map((p) => <ProfileEditor key={p.id} profile={p} />)
        )}
        <form
          className={styles.commissionAdd}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('commissions.namePlaceholder')}
          />
          <button className="btn btn-sm btn-primary" type="submit" disabled={!name.trim() || create.isPending}>
            {t('commissions.add')}
          </button>
        </form>
      </div>
    </div>
  );
}

function ProfileEditor({ profile }: { profile: CommissionProfileDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const instruments = useInstruments();

  const [rows, setRows] = useState<CommissionRateDto[]>(profile.rates);
  const [dirty, setDirty] = useState(false);

  // Re-sync local edits when the server copy changes (after a save or a default toggle).
  useEffect(() => {
    setRows(profile.rates);
    setDirty(false);
  }, [profile.rates]);

  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));
  const invalidate = () => {
    // Rate changes re-derive net P/L across the P/L surfaces, not just this list.
    for (const key of ['commissionProfiles', 'accounts', 'trades', 'trade', 'calendarMonth', 'calendarDay']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const save = useMutation({
    mutationFn: () => api.setCommissionRates(profile.id, rows),
    onSuccess: () => {
      setDirty(false);
      invalidate();
    },
    onError: onErr,
  });
  const update = useMutation({
    mutationFn: (body: { name?: string; isDefault?: boolean }) => api.updateCommissionProfile(profile.id, body),
    onSuccess: invalidate,
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteCommissionProfile(profile.id),
    onSuccess: invalidate,
    onError: onErr,
  });

  const roots = (instruments.data ?? []).map((i) => i.symbolRoot);
  const usedRoots = new Set(rows.map((r) => r.symbolRoot));
  const nextRoot = roots.find((r) => !usedRoots.has(r)) ?? roots[0] ?? '';

  const editRow = (idx: number, patch: Partial<CommissionRateDto>): void => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const addRow = (): void => {
    setRows((prev) => [...prev, newRateRow(nextRoot)]);
    setDirty(true);
  };
  const removeRow = (idx: number): void => {
    setRows((prev) => prev.filter((_, i) => i !== idx));
    setDirty(true);
  };

  return (
    <div className={styles.commissionProfile}>
      <div className={styles.commissionProfileHead}>
        <strong>{profile.name}</strong>
        {profile.isDefault ? (
          <span className="badge badge-success">{t('commissions.default')}</span>
        ) : (
          <button className="btn btn-sm" disabled={update.isPending} onClick={() => update.mutate({ isDefault: true })}>
            {t('commissions.setDefault')}
          </button>
        )}
        <span className="subtle">{t('commissions.accountCount', { count: profile.accountCount })}</span>
        <span className="spacer" />
        <button
          className="btn btn-sm"
          onClick={() => {
            const next = window.prompt(t('commissions.renamePrompt'), profile.name);
            if (next && next.trim() && next.trim() !== profile.name) update.mutate({ name: next.trim() });
          }}
        >
          {t('actions.rename')}
        </button>
        <button
          className="btn btn-sm btn-danger"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(t('commissions.confirmDelete', { name: profile.name }))) remove.mutate();
          }}
        >
          {t('actions.delete')}
        </button>
      </div>

      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>{t('commissions.col.symbol')}</th>
              <th className="num">{t('commissions.col.commission')}</th>
              <th className="num">{t('commissions.col.fee')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="subtle">
                  {t('commissions.noRates')}
                </td>
              </tr>
            ) : (
              rows.map((r, idx) => (
                <tr key={idx}>
                  <td>
                    <select
                      className="input"
                      value={r.symbolRoot}
                      onChange={(e) => editRow(idx, { symbolRoot: e.target.value })}
                    >
                      {!roots.includes(r.symbolRoot) && <option value={r.symbolRoot}>{r.symbolRoot}</option>}
                      {roots.map((root) => (
                        <option key={root} value={root}>
                          {root}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input"
                      value={r.commission}
                      onChange={(e) => editRow(idx, { commission: Number(e.target.value) })}
                    />
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input"
                      value={r.fee}
                      onChange={(e) => editRow(idx, { fee: Number(e.target.value) })}
                    />
                  </td>
                  <td>
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => removeRow(idx)}
                      aria-label={t('actions.delete')}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className={styles.commissionProfileActions}>
        <button className="btn btn-sm" onClick={addRow} disabled={roots.length === 0}>
          {t('commissions.addSymbol')}
        </button>
        <span className="spacer" />
        <button className="btn btn-sm btn-primary" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
          {t('commissions.saveRates')}
        </button>
      </div>
    </div>
  );
}
