import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type AutoCheckKey,
  type PlaybookDto,
  type UpdatePlaybookDto,
  type UpdatePlaybookRuleDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { usePlaybooks, useTwconfigSuggestions } from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useToast } from '../../state/ToastContext';
import { cx } from '../../utils/cx';
import styles from './PlaybooksSection.module.css';
import { InfoTip } from '../../components/InfoTip';
import { randomTagColor } from '../../utils/randomColor';

const DEFAULT_PLAYBOOK_COLOR = '#0ea5e9';

/** Auto-check keys offered in the UI (within_session is reserved server-side — not derivable yet). */
export const UI_AUTO_CHECK_KEYS: AutoCheckKey[] = [
  'stop_respected',
  'no_revenge',
  'cooldown_respected',
  'no_size_escalation',
  'no_violation',
];

/** Strip the ".twconfig" extension to get the bare setup label a suggestion pre-fills. */
function twconfigLabel(note: string): string {
  return note.replace(/\.twconfig$/i, '');
}

export function PlaybooksSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const playbooks = usePlaybooks(true);
  const suggestions = useTwconfigSuggestions();

  const [name, setName] = useState('');
  const [color, setColor] = useState(randomTagColor);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['playbooks'] });
    void queryClient.invalidateQueries({ queryKey: ['trade'] });
  };
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const create = useMutation({
    mutationFn: () => api.createPlaybook({ name: name.trim(), color }),
    onSuccess: () => {
      setName('');
      setColor(randomTagColor());
      invalidate();
    },
    onError: onErr,
  });

  // Suggestions whose label isn't already a playbook name (case-insensitive).
  const existing = new Set((playbooks.data ?? []).map((p) => p.name.toLowerCase()));
  const freshSuggestions = (suggestions.data ?? []).filter((s) => !existing.has(twconfigLabel(s.note).toLowerCase()));

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.playbooks.title')} <InfoTip k="info.settings.playbooks" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.playbooks.desc')}</p>
        <div className={styles.list}>
          {(playbooks.data ?? []).length === 0 ? (
            <span className="subtle">{t('playbooks.empty')}</span>
          ) : (
            (playbooks.data ?? []).map((pb) => (
              <PlaybookEditor key={pb.id} pb={pb} invalidate={invalidate} onErr={onErr} />
            ))
          )}
        </div>

        <form
          className={styles.addPlaybook}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <input
            type="color"
            className="tag-color"
            value={color}
            onChange={(e) => setColor(e.target.value)}
            aria-label={t('playbooks.color')}
          />
          <input
            className="input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('playbooks.namePlaceholder')}
          />
          <button className="btn btn-sm btn-primary" type="submit" disabled={!name.trim() || create.isPending}>
            {t('playbooks.add')}
          </button>
        </form>

        {freshSuggestions.length > 0 && (
          <div>
            <span className="subtle">{t('playbooks.twconfigHint')}</span>
            <div className={styles.suggestions}>
              {freshSuggestions.map((s) => (
                <button
                  key={s.note}
                  type="button"
                  className={styles.suggestChip}
                  onClick={() => setName(twconfigLabel(s.note))}
                  title={t('playbooks.twconfigSeed', { n: s.count })}
                >
                  {twconfigLabel(s.note)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function PlaybookEditor({
  pb,
  invalidate,
  onErr,
}: {
  pb: PlaybookDto;
  invalidate: () => void;
  onErr: (err: unknown) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [ruleLabel, setRuleLabel] = useState('');
  const [ruleAuto, setRuleAuto] = useState<AutoCheckKey | ''>('');

  const update = useMutation({
    mutationFn: (body: UpdatePlaybookDto) => api.updatePlaybook(pb.id, body),
    onSuccess: invalidate,
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: () => api.deletePlaybook(pb.id),
    onSuccess: invalidate,
    onError: onErr,
  });
  const addRule = useMutation({
    mutationFn: () => api.addPlaybookRule(pb.id, { label: ruleLabel.trim(), autoCheckKey: ruleAuto || null }),
    onSuccess: () => {
      setRuleLabel('');
      setRuleAuto('');
      invalidate();
    },
    onError: onErr,
  });
  const updateRule = useMutation({
    mutationFn: (v: { ruleId: string; body: UpdatePlaybookRuleDto }) =>
      api.updatePlaybookRule(pb.id, v.ruleId, v.body),
    onSuccess: invalidate,
    onError: onErr,
  });
  const removeRule = useMutation({
    mutationFn: (ruleId: string) => api.deletePlaybookRule(pb.id, ruleId),
    onSuccess: invalidate,
    onError: onErr,
  });

  return (
    <div className={cx(styles.playbook, pb.archived && styles.archived)}>
      <div className={styles.pbHeader}>
        <input
          type="color"
          className="tag-color"
          value={pb.color ?? DEFAULT_PLAYBOOK_COLOR}
          onChange={(e) => update.mutate({ color: e.target.value })}
          aria-label={t('playbooks.color')}
        />
        <button
          className={styles.pbName}
          onClick={() => {
            const next = window.prompt(t('playbooks.renamePrompt'), pb.name);
            if (next && next.trim() && next.trim() !== pb.name) update.mutate({ name: next.trim() });
          }}
        >
          {pb.name}
        </button>
        <span className={styles.count}>{t('playbooks.tradeCount', { n: pb.tradeCount ?? 0 })}</span>
        <button className="btn btn-sm btn-ghost" onClick={() => update.mutate({ archived: !pb.archived })}>
          {pb.archived ? t('playbooks.unarchive') : t('playbooks.archive')}
        </button>
        <button className="btn btn-sm btn-danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
          {t('actions.delete')}
        </button>
      </div>

      {pb.rules.length > 0 && (
        <div className={styles.rules}>
          {pb.rules.map((r) => (
            <div key={r.id} className={styles.ruleRow}>
              <button
                className={styles.ruleLabel}
                onClick={() => {
                  const next = window.prompt(t('playbooks.ruleRenamePrompt'), r.label);
                  if (next && next.trim() && next.trim() !== r.label)
                    updateRule.mutate({ ruleId: r.id, body: { label: next.trim() } });
                }}
              >
                {r.label}
              </button>
              <select
                className={cx('input', styles.autoSelect)}
                value={r.autoCheckKey ?? ''}
                onChange={(e) =>
                  updateRule.mutate({
                    ruleId: r.id,
                    body: { autoCheckKey: (e.target.value || null) as AutoCheckKey | null },
                  })
                }
                aria-label={t('playbooks.autoCheckLabel')}
              >
                <option value="">{t('playbooks.autoCheck.manual')}</option>
                {UI_AUTO_CHECK_KEYS.map((k) => (
                  <option key={k} value={k}>
                    {t(`playbooks.autoCheck.${k}`)}
                  </option>
                ))}
              </select>
              <button className="btn btn-sm btn-danger" onClick={() => removeRule.mutate(r.id)}>
                {t('actions.delete')}
              </button>
            </div>
          ))}
        </div>
      )}

      <form
        className={styles.addRule}
        onSubmit={(e) => {
          e.preventDefault();
          if (ruleLabel.trim()) addRule.mutate();
        }}
      >
        <input
          className="input"
          value={ruleLabel}
          onChange={(e) => setRuleLabel(e.target.value)}
          placeholder={t('playbooks.rulePlaceholder')}
        />
        <select
          className={cx('input', styles.autoSelect)}
          value={ruleAuto}
          onChange={(e) => setRuleAuto(e.target.value as AutoCheckKey | '')}
          aria-label={t('playbooks.autoCheckLabel')}
        >
          <option value="">{t('playbooks.autoCheck.manual')}</option>
          {UI_AUTO_CHECK_KEYS.map((k) => (
            <option key={k} value={k}>
              {t(`playbooks.autoCheck.${k}`)}
            </option>
          ))}
        </select>
        <button className="btn btn-sm btn-primary" type="submit" disabled={!ruleLabel.trim() || addRule.isPending}>
          {t('playbooks.addRule')}
        </button>
      </form>
    </div>
  );
}
