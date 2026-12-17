import type { TFunction } from 'i18next';
import type { BreakdownDimension } from '@trading-journal/shared';

/**
 * Localize a breakdown group's display label. Group KEYS are stable/raw (a weekday index,
 * an hour, a tag id, …); the human label is derived here so every consumer — the breakdown
 * table and the cohort-compare picker — renders groups identically.
 */
export function groupLabelFor(
  dimension: BreakdownDimension,
  group: { key: string; label: string },
  t: TFunction,
  locale: string,
): string {
  const { key, label } = group;
  switch (dimension) {
    case 'dayOfWeek': {
      // 2023-01-01 was a Sunday → +weekday yields the right day (0=Sun).
      const d = new Date(Date.UTC(2023, 0, 1 + Number(key)));
      return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'long' }).format(d);
    }
    case 'hourOfDay':
      return `${String(Number(key)).padStart(2, '0')}:00`;
    case 'session':
      return t(`reports.session.${key}`);
    case 'durationBucket':
      return t(`reports.duration.${key}`);
    case 'direction':
      return t(`direction.${key}`);
    case 'month': {
      const d = new Date(`${key}-01T00:00:00Z`);
      return new Intl.DateTimeFormat(locale, { timeZone: 'UTC', year: 'numeric', month: 'short' }).format(d);
    }
    case 'week': {
      const d = new Date(`${key}T00:00:00Z`);
      const date = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short', day: 'numeric' }).format(d);
      return t('reports.weekOf', { date });
    }
    case 'planning':
      return key === '__untagged__' ? t('planning.unset') : t(`planning.${key}`);
    case 'confidence':
      return key === '__untagged__' ? t('confidence.unset') : t('confidence.value', { n: key });
    case 'exitType':
      return key === '__untagged__' ? t('risk.exit.unclassified') : t(`risk.exit.${key}`);
    case 'dayType':
      return key === '__untagged__' ? t('reports.dayType.unknown') : t(`reports.dayType.${key}`);
    case 'econDay':
      return key === '__untagged__' ? t('reports.dayType.unknown') : t(`reports.econDay.${key}`);
    case 'strategyTag':
    case 'emotionTag':
    case 'playbook':
      return key === '__untagged__' ? t('reports.breakdown.untagged') : label;
    default:
      return label; // symbol, account
  }
}
