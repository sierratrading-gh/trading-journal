import type { TranslatableMessage } from '@trading-journal/shared';

/**
 * Locale- and timezone-aware formatting via the Intl APIs. Timestamps arrive as
 * ISO-8601 UTC and are rendered in the configured display timezone; numbers and
 * currency follow the active locale. The backend stays locale-free — all of this
 * is presentation.
 */

export function formatDateTime(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

export function formatTimeOfDay(iso: string, locale: string, timeZone: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

export function formatNumber(value: number, locale: string, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);
}

export function formatSignedNumber(value: number, locale: string, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits,
    signDisplay: 'exceptZero',
  }).format(value);
}

export function formatPrice(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatCurrency(value: number, currency: string, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    signDisplay: 'exceptZero',
  }).format(value);
}

export function formatPercent(fraction: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(fraction);
}

/** Compact H/M/S duration (h/m/s are universal unit symbols, not prose). */
export function formatDuration(seconds: number, locale: string): string {
  if (seconds < 60) return `${formatNumber(seconds, locale, 0)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(' ');
}

/** Human file size (B/KB/MB). Unit symbols are universal, not prose. */
export function formatFileSize(bytes: number, locale: string): string {
  if (bytes < 1024) return `${formatNumber(bytes, locale, 0)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${formatNumber(kb, locale, 1)} KB`;
  return `${formatNumber(kb / 1024, locale, 1)} MB`;
}

/** The i18n key for a backend message/error code (see i18n keySeparator note). */
export function messageKey(message: TranslatableMessage): string {
  return `messages.${message.code}`;
}
