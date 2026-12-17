import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PlaybookDto, RuleCheckStatus, TradeDetailDto } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { usePlaybooks } from '../hooks/queries';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import styles from './TradePlaybookCard.module.css';

const STATUSES: RuleCheckStatus[] = ['followed', 'broken', 'na'];
const GLYPH: Record<RuleCheckStatus, string> = { followed: '✓', broken: '✗', na: '–' };

/**
 * The trade's playbook (setup) block: assign a setup, then tick each rule
 * followed / broken / n-a. Auto-verified rules render read-only with an "auto" badge —
 * their status comes from the data. Assigning is optional and cascades to decision siblings.
 * When the trade is untagged, a one-click suggestion (from its own `.twconfig` note, or a
 * sibling copy's setup) is offered.
 */
export function TradePlaybookCard({ trade }: { trade: TradeDetailDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const playbooks = usePlaybooks();
  const assigned = trade.playbook;
  const [picking, setPicking] = useState(false);

  const suggestion = trade.suggestedPlaybook ?? trade.decisionAnnotations?.playbook ?? null;
  const checks = new Map((assigned?.checks ?? []).map((c) => [c.ruleId, c.status]));

  const save = useMutation({
    mutationFn: (body: { playbookId: string | null; checks: { ruleId: string; status: RuleCheckStatus }[] }) =>
      api.setTradePlaybook(trade.id, body),
    onSuccess: () => {
      setPicking(false);
      void queryClient.invalidateQueries({ queryKey: ['trade', trade.id] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['playbooks'] });
    },
    onError: (err: unknown) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const assign = (pb: PlaybookDto) => save.mutate({ playbookId: pb.id, checks: [] });
  const clear = () => save.mutate({ playbookId: null, checks: [] });

  const toggle = (ruleId: string, status: RuleCheckStatus) => {
    if (!assigned) return;
    const next = new Map(checks);
    if (next.get(ruleId) === status) next.delete(ruleId);
    else next.set(ruleId, status);
    const manual = assigned.playbook.rules
      .filter((r) => !r.autoCheckKey)
      .flatMap((r) => {
        const s = next.get(r.id);
        return s ? [{ ruleId: r.id, status: s }] : [];
      });
    save.mutate({ playbookId: assigned.playbook.id, checks: manual });
  };

  const options = (playbooks.data ?? []).filter((p) => !p.archived);
  const showPicker = picking || !assigned;

  return (
    <div className="card" data-tour="trade-playbook">
      <div className="card-header">
        <h2>{t('detail.playbook.title')}</h2>
      </div>
      <div className="card-body stack">
        {showPicker ? (
          <>
            <div className={styles.picker}>
              <select
                className="input"
                value={assigned?.playbook.id ?? ''}
                onChange={(e) => {
                  const pb = options.find((p) => p.id === e.target.value);
                  if (pb) assign(pb);
                }}
                disabled={save.isPending}
                aria-label={t('detail.playbook.choose')}
              >
                <option value="">{t('detail.playbook.choose')}</option>
                {options.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              {assigned && (
                <button className="btn btn-sm btn-ghost" onClick={() => setPicking(false)}>
                  {t('actions.cancel')}
                </button>
              )}
            </div>
            {!assigned && suggestion && (
              <div className={styles.suggest}>
                <span className="subtle">{t('detail.playbook.suggested')}</span>
                <button className={styles.suggestChip} onClick={() => assign(suggestion)} disabled={save.isPending}>
                  {suggestion.name}
                </button>
              </div>
            )}
            {options.length === 0 && <span className="subtle">{t('detail.playbook.noneDefined')}</span>}
          </>
        ) : (
          <div className={styles.header}>
            <span className={styles.dot} style={{ background: assigned.playbook.color ?? 'var(--color-border)' }} />
            <span className={styles.pbName}>{assigned.playbook.name}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => setPicking(true)}>
              {t('actions.change')}
            </button>
            <button className="btn btn-sm btn-danger" onClick={clear} disabled={save.isPending}>
              {t('detail.playbook.clear')}
            </button>
          </div>
        )}

        {assigned && !picking && assigned.playbook.rules.length > 0 && (
          <div className={styles.rules}>
            {assigned.playbook.rules.map((r) => {
              const status = checks.get(r.id);
              return (
                <div key={r.id} className={styles.ruleRow}>
                  <span className={styles.ruleLabel}>{r.label}</span>
                  {r.autoCheckKey ? (
                    <>
                      <span className={styles.autoBadge}>{t('playbooks.auto')}</span>
                      <span className={cx(styles.static, status && styles[status])}>
                        {status ? `${GLYPH[status]} ${t(`playbooks.status.${status}`)}` : '—'}
                      </span>
                    </>
                  ) : (
                    <span className={styles.toggle}>
                      {STATUSES.map((s) => (
                        <button
                          key={s}
                          className={cx(status === s && styles.on, status === s && styles[s])}
                          onClick={() => toggle(r.id, s)}
                          disabled={save.isPending}
                          title={t(`playbooks.status.${s}`)}
                        >
                          {GLYPH[s]}
                        </button>
                      ))}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
