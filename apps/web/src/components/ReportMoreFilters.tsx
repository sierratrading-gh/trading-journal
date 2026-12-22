import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CONFIDENCE_LEVELS,
  CONFIDENCE_UNRATED,
  type AnalyticsQuery,
  type BreakdownDimension,
  type ConfidenceFilterValue,
  type ExitType,
  type PlaybookDto,
  type TagDto,
  type TradeDirection,
  type TradePlanning,
} from '@trading-journal/shared';
import { useSettings } from '../state/SettingsContext';
import { cx } from '../utils/cx';
import styles from './ReportMoreFilters.module.css';

export interface ReportExtraFilters {
  playbookIds?: string[];
  strategyTagIds?: string[];
  emotionTagIds?: string[];
  directions?: TradeDirection[];
  sessions?: ('premarket' | 'rth' | 'overnight')[];
  hours?: number[];
  daysOfWeek?: number[];
  plannings?: (TradePlanning | '__untagged__')[];
  confidences?: ConfidenceFilterValue[];
  exitTypes?: (ExitType | '__untagged__')[];
  dayTypes?: string[];
  econDays?: string[];
  durationBuckets?: string[];
}

interface Props {
  filters: ReportExtraFilters;
  playbooks: PlaybookDto[];
  strategyTags: TagDto[];
  emotionTags: TagDto[];
  onChange: (patch: Partial<ReportExtraFilters>) => void;
  onClearAll: () => void;
}

const SESSIONS = ['premarket', 'rth', 'overnight'] as const;
const DIRECTIONS: TradeDirection[] = ['long', 'short'];
const PLANNINGS: Array<TradePlanning | '__untagged__'> = ['planned', 'unplanned', '__untagged__'];
const EXIT_TYPES: Array<ExitType | '__untagged__'> = ['target', 'stop_out', 'manual', '__untagged__'];
const DAY_TYPES = ['trend', 'range', 'chop', '__untagged__'] as const;
const ECON_DAYS = ['econHigh', 'quiet', '__untagged__'] as const;
const DURATIONS = ['lt1m', '1to5m', '5to30m', '30mto2h', 'gt2h'] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];

function toggleItem<T>(list: readonly T[] | undefined, value: T): T[] | undefined {
  const cur = new Set(list ?? []);
  if (cur.has(value)) cur.delete(value);
  else cur.add(value);
  return cur.size ? [...cur] : undefined;
}

function weekdayLabel(dow: number, locale: string, style: 'short' | 'long'): string {
  // 2023-01-01 was a Sunday → +dow yields the right day (0=Sun).
  const d = new Date(Date.UTC(2023, 0, 1 + dow));
  return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: style }).format(d);
}

/**
 * Combinable page-wide report filter drawer + active removable filter chips.
 * Keeps the primary Reports toolbar clean while unlocking full multi-filter slicing
 * across every card on the page (Overview, Equity, P/L Dist, MFE/MAE, Breakdown, etc.).
 */
export function ReportMoreFilters({
  filters,
  playbooks,
  strategyTags,
  emotionTags,
  onChange,
  onClearAll,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const locale = settings.locale;
  const [open, setOpen] = useState(false);

  const untaggedLabel = t('reports.breakdown.untagged');
  const unknownDayLabel = t('reports.dayType.unknown');

  // Build active chip list for visual feedback + 1-click removal.
  const chips: Array<{ key: string; label: string; remove: () => void }> = [];

  for (const id of filters.strategyTagIds ?? []) {
    const name =
      id === '__untagged__' ? untaggedLabel : (strategyTags.find((x) => x.id === id)?.name ?? id);
    chips.push({
      key: `strat:${id}`,
      label: `${t('reports.dim.strategyTag')}: ${name}`,
      remove: () => onChange({ strategyTagIds: toggleItem(filters.strategyTagIds, id) }),
    });
  }
  for (const id of filters.playbookIds ?? []) {
    const name =
      id === '__untagged__' ? untaggedLabel : (playbooks.find((x) => x.id === id)?.name ?? id);
    chips.push({
      key: `pb:${id}`,
      label: `${t('reports.dim.playbook')}: ${name}`,
      remove: () => onChange({ playbookIds: toggleItem(filters.playbookIds, id) }),
    });
  }
  for (const id of filters.emotionTagIds ?? []) {
    const name =
      id === '__untagged__' ? untaggedLabel : (emotionTags.find((x) => x.id === id)?.name ?? id);
    chips.push({
      key: `emo:${id}`,
      label: `${t('reports.dim.emotionTag')}: ${name}`,
      remove: () => onChange({ emotionTagIds: toggleItem(filters.emotionTagIds, id) }),
    });
  }
  for (const d of filters.directions ?? []) {
    chips.push({
      key: `dir:${d}`,
      label: `${t('reports.dim.direction')}: ${t(`direction.${d}`)}`,
      remove: () => onChange({ directions: toggleItem(filters.directions, d) }),
    });
  }
  for (const s of filters.sessions ?? []) {
    chips.push({
      key: `sess:${s}`,
      label: `${t('reports.dim.session')}: ${t(`reports.session.${s}`)}`,
      remove: () => onChange({ sessions: toggleItem(filters.sessions, s) }),
    });
  }
  for (const h of filters.hours ?? []) {
    chips.push({
      key: `hr:${h}`,
      label: `${t('reports.dim.hourOfDay')}: ${String(h).padStart(2, '0')}:00`,
      remove: () => onChange({ hours: toggleItem(filters.hours, h) }),
    });
  }
  for (const dow of filters.daysOfWeek ?? []) {
    chips.push({
      key: `dow:${dow}`,
      label: `${t('reports.dim.dayOfWeek')}: ${weekdayLabel(dow, locale, 'long')}`,
      remove: () => onChange({ daysOfWeek: toggleItem(filters.daysOfWeek, dow) }),
    });
  }
  for (const p of filters.plannings ?? []) {
    chips.push({
      key: `plan:${p}`,
      label: `${t('reports.dim.planning')}: ${p === '__untagged__' ? t('planning.unset') : t(`planning.${p}`)}`,
      remove: () => onChange({ plannings: toggleItem(filters.plannings, p) }),
    });
  }
  for (const c of filters.confidences ?? []) {
    chips.push({
      key: `conf:${c}`,
      label: `${t('reports.dim.confidence')}: ${c === CONFIDENCE_UNRATED ? t('confidence.unset') : `${c}/5`}`,
      remove: () => onChange({ confidences: toggleItem(filters.confidences, c) }),
    });
  }
  for (const ex of filters.exitTypes ?? []) {
    chips.push({
      key: `exit:${ex}`,
      label: `${t('reports.dim.exitType')}: ${ex === '__untagged__' ? t('risk.exit.unclassified') : t(`risk.exit.${ex}`)}`,
      remove: () => onChange({ exitTypes: toggleItem(filters.exitTypes, ex) }),
    });
  }
  for (const dt of filters.dayTypes ?? []) {
    chips.push({
      key: `dt:${dt}`,
      label: `${t('reports.dim.dayType')}: ${dt === '__untagged__' ? unknownDayLabel : t(`reports.dayType.${dt}`)}`,
      remove: () => onChange({ dayTypes: toggleItem(filters.dayTypes, dt) }),
    });
  }
  for (const ec of filters.econDays ?? []) {
    chips.push({
      key: `ec:${ec}`,
      label: `${t('reports.dim.econDay')}: ${ec === '__untagged__' ? unknownDayLabel : t(`reports.econDay.${ec}`)}`,
      remove: () => onChange({ econDays: toggleItem(filters.econDays, ec) }),
    });
  }
  for (const dur of filters.durationBuckets ?? []) {
    chips.push({
      key: `dur:${dur}`,
      label: `${t('reports.dim.durationBucket')}: ${t(`reports.duration.${dur}`)}`,
      remove: () => onChange({ durationBuckets: toggleItem(filters.durationBuckets, dur) }),
    });
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.bar}>
        <button
          type="button"
          className={`btn btn-sm${open || chips.length > 0 ? ' btn-primary' : ''}`}
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {t('reports.filters.moreFilters')}
          {chips.length > 0 ? ` (${chips.length})` : ''}
          {open ? ' ▲' : ' ▼'}
        </button>

        {chips.map((ch) => (
          <span key={ch.key} className={styles.chip}>
            <span>{ch.label}</span>
            <button
              type="button"
              className={styles.chipRemove}
              onClick={ch.remove}
              aria-label={t('actions.remove')}
            >
              ×
            </button>
          </span>
        ))}

        {chips.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={onClearAll}>
            {t('reports.filters.clearAll')}
          </button>
        )}
      </div>

      {open && (
        <div className={styles.panel}>
          {/* Row 1: Setups, Playbooks, and Emotions (scrollable so long tag lists stay tidy) */}
          <div className={styles.rowTags}>
            <FilterGroup label={t('reports.dim.strategyTag')} scroll>
              {[
                ...strategyTags.map((tg) => ({ id: tg.id, label: tg.name, color: tg.color })),
                { id: '__untagged__', label: untaggedLabel, color: null },
              ].map((item) => {
                const active = Boolean(filters.strategyTagIds?.includes(item.id));
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cx(styles.pill, active && styles.pillActive)}
                    onClick={() => onChange({ strategyTagIds: toggleItem(filters.strategyTagIds, item.id) })}
                  >
                    {item.color && !active && (
                      <span className={styles.dot} style={{ background: item.color }} aria-hidden="true" />
                    )}
                    {item.label}
                  </button>
                );
              })}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.playbook')} scroll>
              {[
                ...playbooks.map((pb) => ({ id: pb.id, label: pb.name, color: pb.color })),
                { id: '__untagged__', label: untaggedLabel, color: null },
              ].map((item) => {
                const active = Boolean(filters.playbookIds?.includes(item.id));
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cx(styles.pill, active && styles.pillActive)}
                    onClick={() => onChange({ playbookIds: toggleItem(filters.playbookIds, item.id) })}
                  >
                    {item.color && !active && (
                      <span className={styles.dot} style={{ background: item.color }} aria-hidden="true" />
                    )}
                    {item.label}
                  </button>
                );
              })}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.emotionTag')} scroll>
              {[
                ...emotionTags.map((tg) => ({ id: tg.id, label: tg.name, color: tg.color })),
                { id: '__untagged__', label: untaggedLabel, color: null },
              ].map((item) => {
                const active = Boolean(filters.emotionTagIds?.includes(item.id));
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cx(styles.pill, active && styles.pillActive)}
                    onClick={() => onChange({ emotionTagIds: toggleItem(filters.emotionTagIds, item.id) })}
                  >
                    {item.color && !active && (
                      <span className={styles.dot} style={{ background: item.color }} aria-hidden="true" />
                    )}
                    {item.label}
                  </button>
                );
              })}
            </FilterGroup>
          </div>

          {/* Row 2: Direction, Session, Day of Week, Hour of Day, Hold Time */}
          <div className={styles.row}>
            <FilterGroup label={t('reports.dim.direction')}>
              {DIRECTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.directions?.includes(d)) && styles.pillActive)}
                  onClick={() => onChange({ directions: toggleItem(filters.directions, d) })}
                >
                  {t(`direction.${d}`)}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.session')}>
              {SESSIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.sessions?.includes(s)) && styles.pillActive)}
                  onClick={() => onChange({ sessions: toggleItem(filters.sessions, s) })}
                >
                  {t(`reports.session.${s}`)}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.dayOfWeek')}>
              {WEEKDAYS.map((dow) => (
                <button
                  key={dow}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.daysOfWeek?.includes(dow)) && styles.pillActive)}
                  title={weekdayLabel(dow, locale, 'long')}
                  onClick={() => onChange({ daysOfWeek: toggleItem(filters.daysOfWeek, dow) })}
                >
                  {weekdayLabel(dow, locale, 'short')}
                </button>
              ))}
            </FilterGroup>

            <div className={styles.group}>
              <span className={styles.groupTitle}>{t('reports.dim.hourOfDay')}</span>
              <div className={styles.hourGrid}>
                {HOURS.map((h) => (
                  <button
                    key={h}
                    type="button"
                    className={cx(
                      styles.pill,
                      styles.hourPill,
                      Boolean(filters.hours?.includes(h)) && styles.pillActive,
                    )}
                    title={`${String(h).padStart(2, '0')}:00`}
                    onClick={() => onChange({ hours: toggleItem(filters.hours, h) })}
                  >
                    {String(h).padStart(2, '0')}
                  </button>
                ))}
              </div>
            </div>

            <FilterGroup label={t('reports.dim.durationBucket')}>
              {DURATIONS.map((dur) => (
                <button
                  key={dur}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.durationBuckets?.includes(dur)) && styles.pillActive)}
                  onClick={() => onChange({ durationBuckets: toggleItem(filters.durationBuckets, dur) })}
                >
                  {t(`reports.duration.${dur}`)}
                </button>
              ))}
            </FilterGroup>
          </div>

          {/* Row 3: Execution & Market Context */}
          <div className={styles.row}>
            <FilterGroup label={t('reports.dim.planning')}>
              {PLANNINGS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.plannings?.includes(p)) && styles.pillActive)}
                  onClick={() => onChange({ plannings: toggleItem(filters.plannings, p) })}
                >
                  {p === '__untagged__' ? t('planning.unset') : t(`planning.${p}`)}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.confidence')}>
              {[...[...CONFIDENCE_LEVELS].reverse(), CONFIDENCE_UNRATED].map((c) => (
                <button
                  key={String(c)}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.confidences?.includes(c)) && styles.pillActive)}
                  onClick={() => onChange({ confidences: toggleItem(filters.confidences, c) })}
                >
                  {c === CONFIDENCE_UNRATED ? t('confidence.unset') : `${c}/5`}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.exitType')}>
              {EXIT_TYPES.map((ex) => (
                <button
                  key={ex}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.exitTypes?.includes(ex)) && styles.pillActive)}
                  onClick={() => onChange({ exitTypes: toggleItem(filters.exitTypes, ex) })}
                >
                  {ex === '__untagged__' ? t('risk.exit.unclassified') : t(`risk.exit.${ex}`)}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.dayType')}>
              {DAY_TYPES.map((dt) => (
                <button
                  key={dt}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.dayTypes?.includes(dt)) && styles.pillActive)}
                  onClick={() => onChange({ dayTypes: toggleItem(filters.dayTypes, dt) })}
                >
                  {dt === '__untagged__' ? unknownDayLabel : t(`reports.dayType.${dt}`)}
                </button>
              ))}
            </FilterGroup>

            <FilterGroup label={t('reports.dim.econDay')}>
              {ECON_DAYS.map((ec) => (
                <button
                  key={ec}
                  type="button"
                  className={cx(styles.pill, Boolean(filters.econDays?.includes(ec)) && styles.pillActive)}
                  onClick={() => onChange({ econDays: toggleItem(filters.econDays, ec) })}
                >
                  {ec === '__untagged__' ? unknownDayLabel : t(`reports.econDay.${ec}`)}
                </button>
              ))}
            </FilterGroup>
          </div>
        </div>
      )}
    </div>
  );
}

function FilterGroup({
  label,
  scroll,
  children,
}: {
  label: string;
  scroll?: boolean;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div className={styles.group}>
      <span className={styles.groupTitle}>{label}</span>
      <div className={scroll ? styles.pillsScroll : styles.pills}>{children}</div>
    </div>
  );
}

/** Map a Breakdown row click (dimension + key) into a ReportExtraFilters patch. */
export function filterPatchFromBreakdown(
  dimension: BreakdownDimension,
  key: string,
): Partial<AnalyticsQuery> | null {
  switch (dimension) {
    case 'playbook':
      return { playbookIds: [key.startsWith('pb:') ? key.slice(3) : key] };
    case 'strategyTag':
      return { strategyTagIds: [key.startsWith('tag:') ? key.slice(4) : key] };
    case 'emotionTag':
      return { emotionTagIds: [key.startsWith('tag:') ? key.slice(4) : key] };
    case 'direction':
      return { directions: [key as TradeDirection] };
    case 'session':
      return { sessions: [key as 'premarket' | 'rth' | 'overnight'] };
    case 'hourOfDay':
      return { hours: [Number(key)] };
    case 'dayOfWeek':
      return { daysOfWeek: [Number(key)] };
    case 'planning':
      return { plannings: [key as TradePlanning | '__untagged__'] };
    case 'confidence':
      return {
        confidences: [
          key === '__untagged__' ? CONFIDENCE_UNRATED : (Number(key) as ConfidenceFilterValue),
        ],
      };
    case 'exitType':
      return { exitTypes: [key as ExitType | '__untagged__'] };
    case 'dayType':
      return { dayTypes: [key] };
    case 'econDay':
      return { econDays: [key] };
    case 'durationBucket':
      return { durationBuckets: [key] };
    default:
      return null;
  }
}
