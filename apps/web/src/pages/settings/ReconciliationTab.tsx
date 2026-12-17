import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  zonedWallClockToUtcMs,
  type ReconcileCandidateDto,
  type ReconcileRequest,
  type TradeListItemDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useAccounts, useOpenTrades, useReconcileDiagnosis, useReconcilePurgePreview } from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useSettings } from '../../state/SettingsContext';
import { useToast } from '../../state/ToastContext';
import { DirectionBadge, OpenBadge } from '../../components/values';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { cx } from '../../utils/cx';
import styles from './ReconciliationTab.module.css';
import { InfoTip } from '../../components/InfoTip';

/** A `datetime-local` value (wall clock in the user's display tz) → UTC ISO instant. */
function localInputToUtcIso(local: string, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
  if (!m) return null;
  const ms = zonedWallClockToUtcMs(+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, 0, tz);
  return new Date(ms).toISOString();
}

export function ReconciliationTab(): JSX.Element {
  return <ReconcileContent />;
}

/** What this tab is for + the normal debugging process, shown above the action cards. */
function IntroCard(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reconcile.intro.title')}</h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('reconcile.intro.body')}</p>
        <div className="stack" style={{ gap: 2 }}>
          <strong>{t('reconcile.intro.processTitle')}</strong>
          <ol className={styles.processList}>
            <li>{t('reconcile.intro.step1')}</li>
            <li>{t('reconcile.intro.step2')}</li>
            <li>{t('reconcile.intro.step3')}</li>
            <li>{t('reconcile.intro.step4')}</li>
            <li>{t('reconcile.intro.step5')}</li>
          </ol>
        </div>
        <p className="subtle">{t('reconcile.intro.fallback')}</p>
      </div>
    </div>
  );
}

function ReconcileContent(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const open = useOpenTrades();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const trades = open.data ?? [];
  const selected = trades.find((tr) => tr.id === selectedId) ?? null;

  return (
    <div className="stack">
      <IntroCard />
      <AutoImportToggle />
      <PurgeCard />

      <div className="card">
        <div className="card-header">
          <h2>{t('settings.reconcile.title')} <InfoTip k="info.settings.reconcile.open" /></h2>
          {trades.length > 0 && (
            <span className="muted">{t('reconcile.openCount', { count: trades.length })}</span>
          )}
        </div>
        <div className="card-body stack">
          <p className="subtle">{t('settings.reconcile.subtitle')}</p>
          {open.isLoading ? (
            <LoadingState />
          ) : open.isError ? (
            <ErrorState onRetry={() => void open.refetch()} />
          ) : trades.length === 0 ? (
            <EmptyState message={t('settings.reconcile.empty')} />
          ) : (
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('reconcile.col.account')}</th>
                    <th>{t('reconcile.col.contract')}</th>
                    <th>{t('reconcile.col.direction')}</th>
                    <th className="num">{t('reconcile.col.qty')}</th>
                    <th>{t('reconcile.col.opened')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {trades.map((tr) => (
                    <tr key={tr.id} className={cx(tr.id === selectedId && styles.selectedRow)}>
                      <td>{tr.accountIdentifier}</td>
                      <td>{tr.contractSymbol}</td>
                      <td>
                        <DirectionBadge direction={tr.direction} />
                      </td>
                      <td className="num">
                        <OpenBadge openQty={tr.openQty} />
                      </td>
                      <td>{f.dateTime(tr.openedAtUtc)}</td>
                      <td>
                        <button
                          className={cx('btn btn-sm', tr.id === selectedId ? '' : 'btn-primary')}
                          onClick={() => setSelectedId(tr.id === selectedId ? null : tr.id)}
                        >
                          {tr.id === selectedId ? t('actions.close') : t('reconcile.action.reconcile')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {selected && <DiagnosisCard trade={selected} onResolved={() => setSelectedId(null)} />}
    </div>
  );
}

/**
 * Pause/resume real-time ingestion. Pausing stops the SierraChart tailer and the
 * live-fills endpoint so the user can purge + manually re-import without auto-import
 * re-adding data, then resume. Backed by the persisted `liveIngestPaused` setting.
 */
function AutoImportToggle(): JSX.Element {
  const { t } = useTranslation();
  const { push } = useToast();
  const { settings, update } = useSettings();
  const [pending, setPending] = useState(false);
  const paused = settings.liveIngestPaused;

  const toggle = async (): Promise<void> => {
    setPending(true);
    try {
      await update({ liveIngestPaused: !paused });
      push('success', paused ? t('reconcile.autoImport.resumed') : t('reconcile.autoImport.pausedToast'));
    } catch {
      push('error', t('common.error'));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={cx('card', paused && styles.dangerCard)}>
      <div className="card-body row">
        <div className="stack" style={{ gap: 2 }}>
          <strong>
            {paused ? t('reconcile.autoImport.paused') : t('reconcile.autoImport.live')}
          </strong>
          <span className="subtle">
            {paused ? t('reconcile.autoImport.pausedHint') : t('reconcile.autoImport.liveHint')}
          </span>
        </div>
        <span className="spacer" />
        <button
          className={cx('btn btn-sm', paused ? 'btn-primary' : '')}
          onClick={() => void toggle()}
          disabled={pending}
        >
          {paused ? t('reconcile.autoImport.resume') : t('reconcile.autoImport.pause')}
        </button>
      </div>
    </div>
  );
}

/**
 * Danger zone: permanently delete an account's records on or after a chosen instant.
 * Trades are derived, so this deletes the underlying fills and recomputes. The cutoff
 * is entered in the user's display timezone and a live preview shows the blast radius
 * before anything is removed.
 */
function PurgeCard(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { settings } = useSettings();
  const accounts = useAccounts();

  const [accountId, setAccountId] = useState('');
  const [localCutoff, setLocalCutoff] = useState('');

  const fromUtc = localCutoff ? localInputToUtcIso(localCutoff, settings.displayTimezone) : null;
  const preview = useReconcilePurgePreview(accountId || null, fromUtc);
  const p = preview.data;

  const purge = useMutation({
    mutationFn: () => api.reconcilePurge(accountId, fromUtc!),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['openTrades'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['reconcilePurgePreview'] });
      void queryClient.invalidateQueries({ queryKey: ['calendarMonth'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const account = accounts.data?.find((a) => a.id === accountId);
  const canDelete = !!accountId && !!fromUtc && (p?.executionsToDelete ?? 0) > 0 && !purge.isPending;

  const confirmPurge = () => {
    if (!fromUtc || !p) return;
    if (
      window.confirm(
        t('reconcile.purge.confirm', {
          account: account?.identifier ?? accountId,
          executions: p.executionsToDelete,
          trades: p.tradesToDelete,
          from: f.dateTime(fromUtc),
        }),
      )
    ) {
      purge.mutate();
    }
  };

  return (
    <div className={cx('card', styles.dangerCard)}>
      <div className="card-header">
        <h2>{t('reconcile.purge.title')} <InfoTip k="info.settings.reconcile.purge" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('reconcile.purge.subtitle')}</p>

        <div className="row">
          <label className="stack" style={{ gap: 2 }}>
            <span className="subtle">{t('reconcile.purge.account')}</span>
            <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">{t('reconcile.purge.accountPlaceholder')}</option>
              {(accounts.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.identifier} ({t('reconcile.purge.tradeCount', { count: a.tradeCount })})
                </option>
              ))}
            </select>
          </label>
          <label className="stack" style={{ gap: 2 }}>
            <span className="subtle">{t('reconcile.purge.cutoff', { tz: settings.displayTimezone })}</span>
            <input
              className="input"
              type="datetime-local"
              value={localCutoff}
              onChange={(e) => setLocalCutoff(e.target.value)}
            />
          </label>
        </div>

        {accountId && fromUtc && (
          <div className={styles.previewBox}>
            {preview.isLoading ? (
              <LoadingState />
            ) : preview.isError ? (
              <ErrorState onRetry={() => void preview.refetch()} />
            ) : p && p.executionsToDelete === 0 ? (
              <span className="subtle">{t('reconcile.purge.nothing')}</span>
            ) : p ? (
              <div className="stack" style={{ gap: 4 }}>
                <strong>
                  {t('reconcile.purge.summary', {
                    executions: p.executionsToDelete,
                    trades: p.tradesToDelete,
                    from: f.dateTime(p.fromUtc),
                  })}
                </strong>
                {p.earliestDeletedUtc && p.latestDeletedUtc && (
                  <span className="subtle">
                    {t('reconcile.purge.range', {
                      first: f.dateTime(p.earliestDeletedUtc),
                      last: f.dateTime(p.latestDeletedUtc),
                    })}
                  </span>
                )}
                {p.tradesStraddling > 0 && (
                  <span className={styles.warn}>⚠ {t('reconcile.purge.straddle', { count: p.tradesStraddling })}</span>
                )}
              </div>
            ) : null}
          </div>
        )}

        <div className="row">
          <span className="spacer" />
          <button className="btn btn-sm btn-danger" onClick={confirmPurge} disabled={!canDelete}>
            {purge.isPending ? t('reconcile.purge.deleting') : t('reconcile.purge.delete')}
          </button>
        </div>
      </div>
    </div>
  );
}

function DiagnosisCard({
  trade,
  onResolved,
}: {
  trade: TradeListItemDto;
  onResolved: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const diag = useReconcileDiagnosis(trade.id);

  // Selected drift groups (keyed by their raw contract symbol). Seeded to the
  // offsetting groups once the diagnosis lands — the likely missing close.
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (!diag.data) return;
    const seed: Record<string, boolean> = {};
    for (const c of diag.data.candidates) seed[c.contractSymbol] = c.offsetsPosition;
    setPicked(seed);
  }, [diag.data]);

  const [exitPrice, setExitPrice] = useState('');
  const [exitTime, setExitTime] = useState('');

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['openTrades'] });
    void queryClient.invalidateQueries({ queryKey: ['reconcileDiagnosis'] });
    void queryClient.invalidateQueries({ queryKey: ['trades'] });
    void queryClient.invalidateQueries({ queryKey: ['calendarMonth'] });
  };

  const resolve = useMutation({
    mutationFn: (body: ReconcileRequest) => api.reconcileTrade(trade.id, body),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      invalidate();
      onResolved();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const candidates = diag.data?.candidates ?? [];
  const pickedExecutionIds = useMemo(
    () => candidates.filter((c) => picked[c.contractSymbol]).flatMap((c) => c.executionIds),
    [candidates, picked],
  );

  // Live projection: the open position plus the net of every selected group.
  const projectedQty = useMemo(() => {
    const base = diag.data?.trade.openQty ?? trade.openQty;
    return candidates
      .filter((c) => picked[c.contractSymbol])
      .reduce((q, c) => q + c.netSignedQty, base);
  }, [candidates, picked, diag.data, trade.openQty]);

  const toggle = (sym: string) => setPicked((p) => ({ ...p, [sym]: !p[sym] }));

  const doMerge = () => {
    if (!pickedExecutionIds.length) return;
    if (window.confirm(t('reconcile.confirmMerge', { count: pickedExecutionIds.length }))) {
      resolve.mutate({ action: 'rekey', executionIds: pickedExecutionIds });
    }
  };

  const doManualClose = () => {
    const price = Number(exitPrice);
    if (!Number.isFinite(price) || exitPrice.trim() === '') {
      push('error', t('reconcile.manual.priceRequired'));
      return;
    }
    if (window.confirm(t('reconcile.manual.confirm', { contract: trade.contractSymbol, price }))) {
      resolve.mutate({
        action: 'manualClose',
        exitPrice: price,
        // datetime-local has no zone; treat the entered wall-clock as UTC for consistency.
        exitTimeUtc: exitTime ? new Date(`${exitTime}:00Z`).toISOString() : undefined,
      });
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('reconcile.diagnosis.title', { contract: trade.contractSymbol })}</h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">
          {t('reconcile.diagnosis.summary', {
            account: trade.accountIdentifier,
            contract: trade.contractSymbol,
            entry: f.price(trade.avgEntry),
          })}
        </p>

        {diag.isLoading ? (
          <LoadingState />
        ) : diag.isError ? (
          <ErrorState onRetry={() => void diag.refetch()} />
        ) : (
          <>
            <section className="stack">
              <h3 className={styles.sectionTitle}>{t('reconcile.candidates.title')}</h3>
              {candidates.length === 0 ? (
                <EmptyState compact message={t('reconcile.candidates.none')} />
              ) : (
                <>
                  <p className="subtle">{t('reconcile.candidates.intro')}</p>
                  <div className="table-wrap">
                    <table className="data">
                      <thead>
                        <tr>
                          <th />
                          <th>{t('reconcile.candidates.col.symbol')}</th>
                          <th className="num">{t('reconcile.candidates.col.net')}</th>
                          <th className="num">{t('reconcile.candidates.col.count')}</th>
                          <th>{t('reconcile.candidates.col.window')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {candidates.map((c) => (
                          <CandidateRow
                            key={c.contractSymbol}
                            candidate={c}
                            checked={!!picked[c.contractSymbol]}
                            onToggle={() => toggle(c.contractSymbol)}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="row">
                    <span className={cx(styles.projected, projectedQty === 0 && styles.projectedFlat)}>
                      {projectedQty === 0
                        ? t('reconcile.projectedFlat')
                        : t('reconcile.projected', { qty: f.signed(projectedQty, 0) })}
                    </span>
                    <span className="spacer" />
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={doMerge}
                      disabled={resolve.isPending || pickedExecutionIds.length === 0}
                    >
                      {resolve.isPending ? t('reconcile.merging') : t('reconcile.merge')}
                    </button>
                  </div>
                </>
              )}
            </section>

            <section className={cx('stack', styles.manualSection)}>
              <h3 className={styles.sectionTitle}>{t('reconcile.manual.title')}</h3>
              <p className="subtle">{t('reconcile.manual.intro')}</p>
              <div className="row">
                <label className="stack" style={{ gap: 2 }}>
                  <span className="subtle">{t('reconcile.manual.exitPrice')}</span>
                  <input
                    className="input"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    value={exitPrice}
                    onChange={(e) => setExitPrice(e.target.value)}
                    placeholder={f.price(trade.avgEntry)}
                  />
                </label>
                <label className="stack" style={{ gap: 2 }}>
                  <span className="subtle">{t('reconcile.manual.exitTime')}</span>
                  <input
                    className="input"
                    type="datetime-local"
                    value={exitTime}
                    onChange={(e) => setExitTime(e.target.value)}
                  />
                </label>
                <span className="spacer" />
                <button className="btn btn-sm" onClick={doManualClose} disabled={resolve.isPending}>
                  {resolve.isPending ? t('reconcile.manual.closing') : t('reconcile.manual.close')}
                </button>
              </div>
              <span className="subtle">{t('reconcile.manual.exitTimeHint')}</span>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

function CandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  candidate: ReconcileCandidateDto;
  checked: boolean;
  onToggle: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  return (
    <tr className={cx('clickable', !candidate.offsetsPosition && styles.nonOffsetting)} onClick={onToggle}>
      <td>
        <input type="checkbox" checked={checked} onChange={onToggle} onClick={(e) => e.stopPropagation()} />
      </td>
      <td>
        {candidate.contractSymbol}
        <div className="subtle">{t('reconcile.candidates.canonical', { canonical: candidate.canonicalSymbol })}</div>
        {candidate.fromTradeHasAnnotations && (
          <div className={styles.warn}>⚠ {t('reconcile.candidates.annotationWarning')}</div>
        )}
      </td>
      <td className="num">{f.signed(candidate.netSignedQty, 0)}</td>
      <td className="num">{candidate.numExecutions}</td>
      <td className="subtle">
        {f.dateTime(candidate.firstExecUtc)}
        {candidate.lastExecUtc !== candidate.firstExecUtc ? ` – ${f.dateTime(candidate.lastExecUtc)}` : ''}
      </td>
    </tr>
  );
}
