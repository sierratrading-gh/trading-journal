import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { TranslatableMessage } from '@trading-journal/shared';
import { useSettings } from '../state/SettingsContext';
import * as fmt from '../format/format';

/** Formatting bound to the active locale + display timezone, plus message translation. */
export function useFormat() {
  const { settings } = useSettings();
  const { t } = useTranslation();
  const { locale, displayTimezone: tz } = settings;

  return useMemo(
    () => ({
      dateTime: (iso: string) => fmt.formatDateTime(iso, locale, tz),
      time: (iso: string) => fmt.formatTimeOfDay(iso, locale, tz),
      number: (n: number, digits?: number) => fmt.formatNumber(n, locale, digits),
      signed: (n: number, digits?: number) => fmt.formatSignedNumber(n, locale, digits),
      price: (n: number) => fmt.formatPrice(n, locale),
      currency: (n: number, currency: string) => fmt.formatCurrency(n, currency, locale),
      percent: (n: number) => fmt.formatPercent(n, locale),
      duration: (s: number) => fmt.formatDuration(s, locale),
      fileSize: (bytes: number) => fmt.formatFileSize(bytes, locale),
      message: (m: TranslatableMessage) => t(fmt.messageKey(m), m.data),
    }),
    [locale, tz, t],
  );
}
