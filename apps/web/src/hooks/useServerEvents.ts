import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { confidenceReminderDelayMs, type TranslatableMessage } from '@trading-journal/shared';
import { api, eventsUrl } from '../api/client';
import { useToast } from '../state/ToastContext';
import { usePrivacy } from '../state/PrivacyContext';
import { messageKey } from '../format/format';
import { playConfidenceReminder, playCooldownAlarm } from '../utils/alarm';
import { useSettings } from '../state/SettingsContext';
import { useMissingSetup } from '../state/MissingSetupContext';

/** Nag cadence for a broken cooldown: repeats at these offsets after the alert. */
const COOLDOWN_NAG_DELAYS_MS = [15_000, 30_000, 45_000, 60_000];

/** Window over which due confidence checks are coalesced (one request, at most one chime). */
const REMINDER_COALESCE_MS = 500;

/** Coalesce back-to-back SSE query invalidations (e.g. a 7-account copy burst) into one refetch. */
const INVALIDATION_COALESCE_MS = 100;

/** Suppress duplicate state-alert toasts/notifications firing across copied accounts within this window. */
const ALERT_TOAST_DEDUP_MS = 5_000;

/**
 * Trade activity older than this is a backlog being caught up on (journal opened
 * mid-session and ingesting the day's fills), not something happening now: its
 * events still refresh the UI — alerts land in the Cockpit list — but raise no
 * browser notification, sound or toast.
 */
const STALE_EVENT_MS = 2 * 60_000;

/** Whether an event's underlying trade activity is too old to be worth interrupting for. */
export function isStaleEvent(triggeredAt: string | undefined, nowMs = Date.now()): boolean {
  if (!triggeredAt) return false;
  const t = Date.parse(triggeredAt);
  return Number.isFinite(t) && nowMs - t > STALE_EVENT_MS;
}

interface ServerEvent {
  kind: string;
  importBatchId?: string;
  jobId?: string;
  status?: string;
  message?: TranslatableMessage | null;
  // Live trade activity (real-time fills):
  tradeId?: string;
  decisionId?: string;
  contractSymbol?: string;
  openQty?: number;
  // Cockpit tilt alerts:
  alertType?: string;
  severity?: 'info' | 'warning' | 'critical';
  /** ISO time of the trade activity behind a trade/alert event (see isStaleEvent). */
  triggeredAt?: string;
}

/**
 * Subscribe to the backend SSE stream: show a toast when an import
 * flips to ready/failed and refresh the relevant queries. EventSource reconnects
 * automatically, so this also covers transient drops.
 */
export function useServerEvents(): void {
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { t } = useTranslation();
  const { maskMessage } = usePrivacy();
  // Pending cooldown-nag timeouts + the violations already nagged (so an SSE
  // reconnect replaying an alert doesn't restart its minute of nagging).
  const nagTimeouts = useRef<number[]>([]);
  const naggedKeys = useRef<Set<string>>(new Set());
  // Dedup recent alert toasts/notifications by decision (or type for state alerts).
  const recentAlertToasts = useRef<Map<string, number>>(new Map());
  // Coalesced query-key invalidations so a 7-account burst triggers one clean refetch.
  const pendingInvalidations = useRef<Set<string>>(new Set());
  const invalidationTimer = useRef<number | null>(null);

  // "Rate your entry" reminder (confidence 1–5). The setting is read through a ref so
  // toggling it doesn't tear down and reopen the SSE connection.
  const { settings } = useSettings();
  const { enqueue: enqueueMissingSetup } = useMissingSetup();
  const reminderEnabled = useRef(settings.cockpit.confidenceReminderEnabled);
  reminderEnabled.current = settings.cockpit.confidenceReminderEnabled;
  const requireSetupRef = useRef(settings.cockpit.requireStrategyTag);
  requireSetupRef.current = settings.cockpit.requireStrategyTag;
  const enqueueMissingRef = useRef(enqueueMissingSetup);
  enqueueMissingRef.current = enqueueMissingSetup;
  const closedSetupIds = useRef<Set<string>>(new Set());
  const closedSetupFlush = useRef<number | null>(null);
  // Per-trade pending checks (also the replay guard), ids whose 10s window has passed,
  // a symbol per id for the toast, and the coalescing flush timer.
  const reminderTimers = useRef<Map<string, number>>(new Map());
  const remindedIds = useRef<Set<string>>(new Set());
  const dueIds = useRef<Set<string>>(new Set());
  const reminderSymbols = useRef<Map<string, string>>(new Map());
  const reminderFlush = useRef<number | null>(null);

  useEffect(() => {
    const source = new EventSource(eventsUrl);

    const scheduleInvalidate = (...keys: string[]) => {
      for (const k of keys) pendingInvalidations.current.add(k);
      if (invalidationTimer.current === null) {
        invalidationTimer.current = window.setTimeout(() => {
          invalidationTimer.current = null;
          const batch = [...pendingInvalidations.current];
          pendingInvalidations.current.clear();
          for (const key of batch) {
            void queryClient.invalidateQueries({ queryKey: [key] });
          }
        }, INVALIDATION_COALESCE_MS);
      }
    };

    /**
     * Check every trade whose window has passed in ONE request and chime at most once:
     * a copy-fleet entry fires `trade.opened` per account, and the server counts a trade
     * as rated when any member of its decision is, so rating one copy silences them all.
     */
    const flushReminders = () => {
      reminderFlush.current = null;
      const ids = [...dueIds.current];
      dueIds.current.clear();
      if (ids.length === 0 || !reminderEnabled.current) return;
      api
        .getUnratedTrades(ids)
        .then(({ unratedIds }) => {
          if (unratedIds.length === 0 || !reminderEnabled.current) return;
          playConfidenceReminder();
          const symbol = reminderSymbols.current.get(unratedIds[0]!) ?? '';
          push('info', t('cockpit.confidenceReminder.toast', { symbol }));
        })
        .catch(() => {
          // best-effort nudge — a failed check just stays quiet
        })
        .finally(() => {
          for (const id of ids) reminderSymbols.current.delete(id);
        });
    };

    /** Schedule the unrated-entry check for 10s after this trade's entry fill. */
    const scheduleReminder = (tradeId: string, symbol: string, triggeredAt: string | undefined) => {
      if (!reminderEnabled.current || remindedIds.current.has(tradeId)) return;
      remindedIds.current.add(tradeId);
      reminderSymbols.current.set(tradeId, symbol);
      const timer = window.setTimeout(() => {
        reminderTimers.current.delete(tradeId);
        dueIds.current.add(tradeId);
        if (reminderFlush.current === null) {
          reminderFlush.current = window.setTimeout(flushReminders, REMINDER_COALESCE_MS);
        }
      }, confidenceReminderDelayMs(triggeredAt, Date.now()));
      reminderTimers.current.set(tradeId, timer);
    };

    source.onmessage = (event: MessageEvent<string>) => {
      let data: ServerEvent;
      try {
        data = JSON.parse(event.data) as ServerEvent;
      } catch {
        return;
      }

      if (data.kind === 'providers.updated') {
        void queryClient.invalidateQueries({ queryKey: ['dataProviders'] });
        return;
      }

      if (data.kind === 'marketData.updated') {
        void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
        void queryClient.invalidateQueries({ queryKey: ['marketDataCoverage'] });
        void queryClient.invalidateQueries({ queryKey: ['trades'] });
        void queryClient.invalidateQueries({ queryKey: ['trade'] });
        void queryClient.invalidateQueries({ queryKey: ['calendarDay'] });
        return;
      }

      // Cockpit tilt alert: refresh the live session, toast it, and (if the user granted
      // permission) raise a browser notification so it lands even when the tab's backgrounded.
      if (data.kind === 'cockpit.alert') {
        scheduleInvalidate('cockpitSession');
        // Mask the account identifier in the alert text/notification when privacy mode is on.
        const msg = data.message ? maskMessage(data.message) : null;
        const text = msg ? t(messageKey(msg), msg.data) : '';
        // Backlog catch-up: the alert is persisted and shows in the Cockpit list; just
        // don't toast, notify, or sound for it.
        if (text && !isStaleEvent(data.triggeredAt)) {
          // Deduplicate across copied accounts: one toast/notification/alarm per decision
          // (or per alert type within 5s for state-based alerts like consecutive_losses).
          const nowMs = Date.now();
          const dedupKey = data.decisionId
            ? `${data.alertType ?? 'alert'}:dec:${data.decisionId}`
            : data.tradeId
              ? `${data.alertType ?? 'alert'}:tr:${data.tradeId}`
              : `${data.alertType ?? 'alert'}:state`;
          const lastShown = recentAlertToasts.current.get(dedupKey);
          const isDuplicateToast =
            lastShown !== undefined &&
            (data.decisionId != null || nowMs - lastShown < ALERT_TOAST_DEDUP_MS);
          if (!isDuplicateToast) {
            recentAlertToasts.current.set(dedupKey, nowMs);
            push(data.severity === 'critical' ? 'error' : 'info', text);
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try {
                new Notification(t('cockpit.notify.title'), {
                  body: text,
                  tag: data.decisionId ?? data.tradeId ?? data.alertType,
                });
              } catch {
                // notifications best-effort
              }
            }
          }
          // A broken cooldown gets a full minute of nagging: the distinct alarm now,
          // then alarm + toast every 15s — hard to tune out, by design. Keyed per
          // decision (falling back to trade) so a 7-account copy triggers one alarm sequence.
          if (data.alertType === 'cooldown_violation') {
            const key = data.decisionId ?? data.tradeId ?? `${data.alertType}:${text}`;
            if (!naggedKeys.current.has(key)) {
              naggedKeys.current.add(key);
              playCooldownAlarm();
              for (const delay of COOLDOWN_NAG_DELAYS_MS) {
                nagTimeouts.current.push(
                  window.setTimeout(() => {
                    playCooldownAlarm();
                    push('error', t('cockpit.nag.cooldown', { text }));
                  }, delay),
                );
              }
            }
          }
        }
        return;
      }

      // Live trade activity (real-time fills): a position opened, scaled, or closed.
      // Refresh the trades list, the open trade's detail, and the calendar, then notify
      // (scale in/out updates refresh silently to avoid toast spam).
      if (data.kind.startsWith('trade.')) {
        scheduleInvalidate('trades', 'trade', 'calendarMonth', 'calendarDay', 'accounts', 'cockpitSession');
        const symbol = data.contractSymbol ?? '';
        if (isStaleEvent(data.triggeredAt)) return;
        if (data.kind === 'trade.opened') {
          const qty = (data.openQty ?? 0) > 0 ? `+${data.openQty}` : String(data.openQty ?? 0);
          push('info', t('trades.openedToast', { symbol, qty }));
          // Live entry: nudge for a confidence rating if none lands within 10s of the fill.
          if (data.tradeId) scheduleReminder(data.tradeId, symbol, data.triggeredAt);
        } else if (data.kind === 'trade.closed') {
          push('info', t('trades.closedToast', { symbol }));
          if (data.tradeId && requireSetupRef.current) {
            closedSetupIds.current.add(data.tradeId);
            if (closedSetupFlush.current === null) {
              closedSetupFlush.current = window.setTimeout(() => {
                closedSetupFlush.current = null;
                const ids = [...closedSetupIds.current];
                closedSetupIds.current.clear();
                if (ids.length === 0 || !requireSetupRef.current) return;
                api
                  .getMissingSetupTrades(ids)
                  .then(({ trades }) => {
                    if (trades.length > 0 && requireSetupRef.current) {
                      enqueueMissingRef.current(trades);
                    }
                  })
                  .catch(() => undefined);
              }, REMINDER_COALESCE_MS);
            }
          }
        }
        return;
      }

      void queryClient.invalidateQueries({ queryKey: ['imports'] });
      if (data.status === 'ready') {
        void queryClient.invalidateQueries({ queryKey: ['trades'] });
        void queryClient.invalidateQueries({ queryKey: ['accounts'] });
        void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
        void queryClient.invalidateQueries({ queryKey: ['calendarMonth'] });
        void queryClient.invalidateQueries({ queryKey: ['calendarDay'] });
        // The import pipeline fetches market data per (contract, day) — new
        // registry rows may have appeared, so refresh the Settings files table.
        void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      }

      if (data.message) {
        const kind = data.status === 'failed' ? 'error' : data.status === 'ready' ? 'success' : 'info';
        push(kind, t(messageKey(data.message), data.message.data));
      }
    };

    const timeouts = nagTimeouts.current;
    return () => {
      source.close();
      for (const id of timeouts) window.clearTimeout(id);
      timeouts.length = 0;
      for (const id of reminderTimers.current.values()) window.clearTimeout(id);
      reminderTimers.current.clear();
      if (reminderFlush.current !== null) window.clearTimeout(reminderFlush.current);
      reminderFlush.current = null;
      dueIds.current.clear();
      if (closedSetupFlush.current !== null) window.clearTimeout(closedSetupFlush.current);
      closedSetupFlush.current = null;
      closedSetupIds.current.clear();
      if (invalidationTimer.current !== null) window.clearTimeout(invalidationTimer.current);
      invalidationTimer.current = null;
      pendingInvalidations.current.clear();
    };
  }, [queryClient, push, t, maskMessage]);
}
