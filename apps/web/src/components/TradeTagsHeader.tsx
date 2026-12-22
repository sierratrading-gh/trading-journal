import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TagDto, TagType } from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useTags } from '../hooks/queries';
import { useToast } from '../state/ToastContext';
import { useFormat } from '../hooks/useFormat';
import { cx } from '../utils/cx';
import { sortTags } from '../utils/tagGroups';
import { TagPickerPopover } from './TagPickerPopover';
import styles from './tagPicker.module.css';

const TYPES: TagType[] = ['strategy', 'emotion'];

/**
 * Tags shown in the trade header: applied tags as chips (click to remove) plus a
 * "+" per tag type that opens a quick picker of the existing tags of that type.
 * Tags themselves are created in Settings; this only applies/removes them. Saves
 * in the background (the trade query is refetched on success).
 */
export function TradeTagsHeader({
  tradeId,
  tradeIds,
  selected,
  decisionTags = [],
  onSaved,
}: {
  tradeId: string;
  /** Optional sibling trade ids (for grouped decision cards) so tag toggles sync across all copies. */
  tradeIds?: readonly string[];
  selected: TagDto[];
  /** Tags applied on sibling copies of this trade's decision but not here — shown as ghost chips; clicking applies here too. */
  decisionTags?: TagDto[];
  /** Called after a successful save — lets callers refresh views beyond the trade detail (e.g. the Cockpit feed). */
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const tags = useTags();
  const selectedIds = new Set(selected.map((tg) => tg.id));
  const targetIds = tradeIds && tradeIds.length > 0 ? tradeIds : [tradeId];

  const setTags = useMutation({
    mutationFn: async (tagIds: string[]) => {
      await Promise.all(targetIds.map((id) => api.setTradeTags(id, tagIds)));
    },
    onSuccess: () => {
      for (const id of targetIds) {
        void queryClient.invalidateQueries({ queryKey: ['trade', id] });
      }
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const toggle = (tagId: string) => {
    const next = new Set(selectedIds);
    if (next.has(tagId)) next.delete(tagId);
    else next.add(tagId);
    setTags.mutate([...next]);
  };

  return (
    <div className={styles.tagGroups}>
      {TYPES.map((type) => {
        const applied = selected.filter((tg) => tg.type === type);
        const available = sortTags((tags.data ?? []).filter((tg) => tg.type === type));
        return (
          <div key={type} className={styles.tagGroup}>
            <span className={styles.tagGroupLabel}>{t(`tags.type.${type}`)}</span>
            <TagPickerPopover
              available={available}
              selectedIds={selectedIds}
              disabled={setTags.isPending}
              onToggle={toggle}
              label={t('detail.tags.add', { type: t(`tags.type.${type}`) })}
            />
            {applied.map((tg) => (
              <button
                key={tg.id}
                type="button"
                className={cx(styles.tagChip, styles.on)}
                onClick={() => toggle(tg.id)}
                disabled={setTags.isPending}
                title={t('detail.tags.remove')}
              >
                <span
                  className={styles.tagDot}
                  style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
                />
                {tg.name}
                <span className={styles.tagChipX} aria-hidden>
                  ×
                </span>
              </button>
            ))}
            {decisionTags
              .filter((tg) => tg.type === type)
              .map((tg) => (
                <button
                  key={tg.id}
                  type="button"
                  className={styles.tagChip}
                  onClick={() => toggle(tg.id)}
                  disabled={setTags.isPending}
                  title={t('detail.decision.tagHint')}
                >
                  <span
                    className={styles.tagDot}
                    style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
                  />
                  {tg.name}
                </button>
              ))}
          </div>
        );
      })}
    </div>
  );
}
