import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  TAG_VALENCES,
  type TagDto,
  type TagType,
  type TagValence,
  type UpdateReadinessCheckDto,
  type UpdateTagDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import { useReadinessChecks, useTags } from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useToast } from '../../state/ToastContext';
import { useSettings } from '../../state/SettingsContext';
import { cx } from '../../utils/cx';
import { groupByValence, sortTags } from '../../utils/tagGroups';
import { PlaybooksSection } from './PlaybooksSection';
import styles from './JournalingTab.module.css';
import { InfoTip } from '../../components/InfoTip';
import { randomTagColor } from '../../utils/randomColor';

const DEFAULT_TAG_COLOR = '#6366f1';
const TAG_SETS: TagType[] = ['strategy', 'emotion', 'session'];

export function JournalingTab(): JSX.Element {
  return (
    <div className="stack">
      <MandatorySetupSection />
      <MentalReadinessSection />
      <TagsSection />
      <PlaybooksSection />
    </div>
  );
}

function MandatorySetupSection(): JSX.Element {
  const { t } = useTranslation();
  const { settings, update } = useSettings();
  const { push } = useToast();
  const enabled = settings.cockpit.requireStrategyTag;

  const toggle = async (next: boolean) => {
    try {
      await update({ cockpit: { ...settings.cockpit, requireStrategyTag: next } });
      push('success', t('settings.saved'));
    } catch {
      push('error', t('common.error'));
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.mandatorySetup.title')}</h2>
      </div>
      <div className="card-body">
        <label className="row" style={{ gap: '10px', alignItems: 'flex-start', cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => void toggle(e.target.checked)}
            style={{ marginTop: '3px' }}
          />
          <span>
            <strong>{t('settings.mandatorySetup.label')}</strong>
            <div className="subtle">{t('settings.mandatorySetup.hint')}</div>
          </span>
        </label>
      </div>
    </div>
  );
}

function TagsSection(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.tags.title')} <InfoTip k="info.settings.tags" /></h2>
      </div>
      <div className={cx('card-body', styles.tagSets)}>
        {TAG_SETS.map((type) => (
          <TagSetEditor key={type} type={type} />
        ))}
      </div>
    </div>
  );
}

function TagSetEditor({ type }: { type: TagType }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const tags = useTags();
  const items = sortTags((tags.data ?? []).filter((tg) => tg.type === type));
  // Emotions carry a positive/negative valence; the other sets don't.
  const hasValence = type === 'emotion';

  const [name, setName] = useState('');
  const [color, setColor] = useState(randomTagColor);
  const [valence, setValence] = useState<TagValence>('positive');

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['tags'] });
    void queryClient.invalidateQueries({ queryKey: ['trade'] });
  };
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const create = useMutation({
    mutationFn: () =>
      api.createTag({ type, name: name.trim(), color, ...(hasValence ? { valence } : {}) }),
    onSuccess: () => {
      setName('');
      setColor(randomTagColor());
      invalidate();
    },
    onError: onErr,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; body: UpdateTagDto }) => api.updateTag(v.id, v.body),
    onSuccess: invalidate,
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteTag(id),
    onSuccess: invalidate,
    onError: onErr,
  });

  return (
    <div className={styles.tagSet}>
      <h3>{t(`tags.type.${type}`)}</h3>
      <div className={styles.tagList}>
        {items.length === 0 ? (
          <span className="subtle">{t('tags.empty')}</span>
        ) : hasValence ? (
          groupByValence(items).map((group) => (
            <div key={group.valence ?? 'unset'} className={styles.tagList}>
              <span className={styles.valenceHeading}>
                {t(`tags.valence.${group.valence ?? 'unset'}`)}
              </span>
              {group.tags.map((tg) => (
                <TagRow key={tg.id} tag={tg} hasValence onUpdate={update.mutate} onRemove={remove.mutate} removing={remove.isPending} />
              ))}
            </div>
          ))
        ) : (
          items.map((tg) => (
            <TagRow key={tg.id} tag={tg} onUpdate={update.mutate} onRemove={remove.mutate} removing={remove.isPending} />
          ))
        )}
      </div>
      <form
        className={styles.tagAdd}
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
          aria-label={t('tags.color')}
        />
        <input
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('tags.namePlaceholder')}
        />
        {hasValence && (
          <select
            className={cx('input', styles.valenceSelect)}
            value={valence}
            onChange={(e) => setValence(e.target.value as TagValence)}
            aria-label={t('tags.valence.label')}
          >
            {TAG_VALENCES.map((v) => (
              <option key={v} value={v}>
                {t(`tags.valence.${v}`)}
              </option>
            ))}
          </select>
        )}
        <button className="btn btn-sm btn-primary" type="submit" disabled={!name.trim() || create.isPending}>
          {t('tags.add')}
        </button>
      </form>
    </div>
  );
}

/**
 * One editable tag row: colour swatch, click-to-rename name, and (for emotions) the
 * positive/negative valence that decides which group it lands in across the UI.
 */
function TagRow({
  tag,
  hasValence,
  onUpdate,
  onRemove,
  removing,
}: {
  tag: TagDto;
  hasValence?: boolean;
  onUpdate: (v: { id: string; body: UpdateTagDto }) => void;
  onRemove: (id: string) => void;
  removing: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className={styles.tagRow}>
      <input
        type="color"
        className="tag-color"
        value={tag.color ?? DEFAULT_TAG_COLOR}
        onChange={(e) => onUpdate({ id: tag.id, body: { color: e.target.value } })}
        aria-label={t('tags.color')}
      />
      <button
        className={styles.tagNameBtn}
        onClick={() => {
          const next = window.prompt(t('tags.renamePrompt'), tag.name);
          if (next && next.trim() && next.trim() !== tag.name)
            onUpdate({ id: tag.id, body: { name: next.trim() } });
        }}
      >
        {tag.name}
      </button>
      {hasValence && (
        <select
          className={cx('input', styles.valenceSelect)}
          value={tag.valence ?? 'positive'}
          onChange={(e) => onUpdate({ id: tag.id, body: { valence: e.target.value as TagValence } })}
          aria-label={t('tags.valence.label')}
        >
          {TAG_VALENCES.map((v) => (
            <option key={v} value={v}>
              {t(`tags.valence.${v}`)}
            </option>
          ))}
        </select>
      )}
      <button
        className="btn btn-sm btn-danger"
        onClick={() => onRemove(tag.id)}
        disabled={removing}
      >
        {t('actions.delete')}
      </button>
    </div>
  );
}

function MentalReadinessSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const checks = useReadinessChecks();
  const items = checks.data ?? [];

  const [label, setLabel] = useState('');

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['readinessChecks'] });
    // Deleting/editing a check changes what the Calendar Day gate renders.
    void queryClient.invalidateQueries({ queryKey: ['calendarDay'] });
  };
  const onErr = (err: unknown) =>
    push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));

  const create = useMutation({
    mutationFn: () => api.createReadinessCheck({ label: label.trim() }),
    onSuccess: () => {
      setLabel('');
      invalidate();
    },
    onError: onErr,
  });
  const update = useMutation({
    mutationFn: (v: { id: string; body: UpdateReadinessCheckDto }) => api.updateReadinessCheck(v.id, v.body),
    onSuccess: invalidate,
    onError: onErr,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteReadinessCheck(id),
    onSuccess: invalidate,
    onError: onErr,
  });

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.readiness.title')} <InfoTip k="info.settings.readiness" /></h2>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.readiness.desc')}</p>
        <div className={styles.tagList}>
          {items.length === 0 ? (
            <span className="subtle">{t('readiness.empty')}</span>
          ) : (
            items.map((c) => (
              <div key={c.id} className={styles.tagRow}>
                <button
                  className={styles.tagNameBtn}
                  onClick={() => {
                    const next = window.prompt(t('readiness.renamePrompt'), c.label);
                    if (next && next.trim() && next.trim() !== c.label)
                      update.mutate({ id: c.id, body: { label: next.trim() } });
                  }}
                >
                  {c.label}
                </button>
                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => remove.mutate(c.id)}
                  disabled={remove.isPending}
                >
                  {t('actions.delete')}
                </button>
              </div>
            ))
          )}
        </div>
        <form
          className={styles.tagAdd}
          onSubmit={(e) => {
            e.preventDefault();
            if (label.trim()) create.mutate();
          }}
        >
          <input
            className="input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t('readiness.namePlaceholder')}
          />
          <button className="btn btn-sm btn-primary" type="submit" disabled={!label.trim() || create.isPending}>
            {t('readiness.add')}
          </button>
        </form>
      </div>
    </div>
  );
}
