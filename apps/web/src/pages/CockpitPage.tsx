import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  GOAL_OUTCOMES,
  SESSION_GRADES,
  rankTradeQuality,
  type CalendarPnlPointDto,
  type CockpitAccountStateDto,
  type CockpitAlertDto,
  type CockpitSessionDto,
  type CockpitTradeDto,
  type CooldownReason,
  type DayPeriod,
  type ExecutionScoreDto,
  type GoalOutcome,
  type PreviousWorstTradeDto,
  type SessionGrade,
  type UpsertDayPlanDto,
  type UpsertSessionReviewDto,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../api/client';
import { useCockpitSession, useTags, useTradeNotes, useUpcomingEconEvents } from '../hooks/queries';
import { useFormat } from '../hooks/useFormat';
import { useSettings } from '../state/SettingsContext';
import { useAccountScope } from '../state/AccountScopeContext';
import { usePrivacy } from '../state/PrivacyContext';
import { useToast } from '../state/ToastContext';
import { useTour } from '../tour/TourContext';
import { ErrorState, LoadingState } from '../components/states';
import { CockpitPnl, DirectionBadge, OpenBadge, Dash, rTotalTitle } from '../components/values';
import { Pagination } from '../components/Pagination';
import { DayPnlCurve } from '../components/DayPnlCurve';
import { Stat } from '../components/Stat';
import { PlanningToggle } from '../components/PlanningToggle';
import { ConfidencePicker } from '../components/ConfidencePicker';
import { TradeTagsHeader } from '../components/TradeTagsHeader';
import { TradeFeedAnnotations } from '../components/TradeFeedAnnotations';
import { DayNotesCard } from '../components/DayNotesCard';
import { BreathPacer } from '../components/BreathPacer';
import { MissedTradesCard } from '../components/MissedTradesCard';
import { DailyIntention } from '../components/DailyIntention';
import { AiInsightsPanel } from '../components/AiInsightsPanel';
import { AccountDayCard } from '../components/AccountDayCard';
import { ManualTradeModal } from '../components/ManualTradeModal';
import { PreflightBriefing } from '../components/PreflightBriefing';
import { TradePickCard } from '../components/TradePickCard';
import { cx } from '../utils/cx';
import {
  buildRunningPnlByGroup,
  groupCockpitTrades,
  type CockpitTradeGroup,
} from '../utils/cockpitFeed';
import { groupByValence, sortTags } from '../utils/tagGroups';
import { PNL_MASK } from '../state/PrivacyContext';
import styles from './CockpitPage.module.css';
import { AutoTextarea } from '../components/AutoTextarea';

/**
 * Session R total over closed trades that have a risk denominator (null when none do).
 * Size-weighted (`rMultiple × qty`), like the calendar's day total: per-trade R divides
 * size out, so summing it bare would let a session of small winners and big losers read
 * green while the dollars are red. Weighted, it means "units of one contract's standard
 * risk won or lost" and tracks the P/L it stands in for under "Hide P/L".
 */
function sessionR(trades: readonly CockpitTradeDto[]): number | null {
  let total = 0;
  let rated = 0;
  for (const tr of trades) {
    if (tr.status === 'closed' && tr.rMultiple != null) {
      total += tr.rMultiple * tr.qtyTotal;
      rated += 1;
    }
  }
  return rated > 0 ? total : null;
}

/** Closed trades in the session whose R rests on an estimated denominator (drives the ≈ mark). */
function sessionEstimatedCount(trades: readonly CockpitTradeDto[]): number {
  return trades.filter((tr) => tr.status === 'closed' && tr.rMultiple != null && tr.riskSource === 'estimated')
    .length;
}

// Per-outcome accent classes for the goal-grade pills + the closed-banner badge.
// Explicit maps (not dynamic `styles[...]`) so the camelCaseOnly CSS-module keys resolve;
// values are `string | undefined` (noUncheckedIndexedAccess) and cx() tolerates falsy.
const GOAL_BTN_CLASS: Record<GoalOutcome, string | undefined> = {
  met: styles.goalBtnMet,
  partial: styles.goalBtnPartial,
  missed: styles.goalBtnMissed,
};
const GOAL_BADGE_CLASS: Record<GoalOutcome, string | undefined> = {
  met: styles.goalBadgeMet,
  partial: styles.goalBadgePartial,
  missed: styles.goalBadgeMissed,
};

export function CockpitPage(): JSX.Element {
  const { t } = useTranslation();
  const [manualOpen, setManualOpen] = useState(false);
  const { scope: accountScope } = useAccountScope();
  // Optional `?date=` reviews a past session by its start date; default = the live one.
  const [params] = useSearchParams();
  const dateParam = params.get('date') || undefined;
  const isLive = !dateParam;
  const session = useCockpitSession(dateParam);
  // Day-note mutations live in a card that normally feeds off the calendar-day query; on the
  // Cockpit the notes ride in the session payload, so refresh that after each add/edit/delete.
  const refresh = useRefreshSession();
  // 'auto' shows the guided pre-flight once per live session-day (until seen/skipped);
  // 'open' force-reopens it; 'closed' goes straight to the dashboard.
  const [preflight, setPreflight] = useState<'auto' | 'open' | 'closed'>('auto');
  // The end-of-day close-session wizard (pre-flight's closing mirror), launched on demand.
  const [closeWizard, setCloseWizard] = useState(false);

  const s = useMemo<CockpitSessionDto | undefined>(() => {
    const raw = session.data;
    if (!raw || accountScope === null) return raw;
    if (accountScope.length === 0) return { ...raw, trades: [], alerts: [] };
    const selectedSet = new Set(accountScope);
    return {
      ...raw,
      trades: raw.trades.filter((tr) => selectedSet.has(tr.accountId)),
      alerts: raw.alerts.filter((a) => a.accountId === null || selectedSet.has(a.accountId)),
    };
  }, [session.data, accountScope]);

  if (session.isLoading) return <LoadingState />;
  if (session.isError || !s) return <ErrorState onRetry={() => void session.refetch()} />;

  const sessionClosed = s.review?.closedAt != null;
  const showPreflight =
    !closeWizard &&
    (preflight === 'open' || (preflight === 'auto' && isLive && !sessionClosed && !preflightSeen(s.tradingDate)));

  if (showPreflight) {
    return (
      <CockpitPreflight
        session={s}
        onDone={() => {
          markPreflightSeen(s.tradingDate);
          setPreflight('closed');
        }}
      />
    );
  }

  if (closeWizard) {
    return <CockpitCloseWizard session={s} onDone={() => setCloseWizard(false)} />;
  }

  return (
    <div className="stack">
      <ManualTradeModal open={manualOpen} onClose={() => setManualOpen(false)} />
      <AutoCheckin session={s} isLive={isLive} />
      <div className="page-header" data-tour="cockpit-header">
        <h1>{t('cockpit.title')}</h1>
        <span className="spacer" />
        <button type="button" className="btn btn-sm" onClick={() => setManualOpen(true)}>
          {t('manualTrade.addButton')}
        </button>
        {isLive && !sessionClosed && (
          <button className="btn btn-sm" onClick={() => setPreflight('open')}>
            {t('cockpit.preflight.relaunch')}
          </button>
        )}
        {/* End the day deliberately: recap → state → reflection → grade → carry-forward → AI.
            Also offered on past sessions so yesterday can be reviewed retroactively. */}
        {!sessionClosed && (
          <button
            className="btn btn-sm btn-primary"
            data-tour="cockpit-close-btn"
            onClick={() => setCloseWizard(true)}
          >
            {t('cockpit.close.button')}
          </button>
        )}
        <span className="subtle">{t('cockpit.session', { date: s.tradingDate })}</span>
      </div>
      {sessionClosed && <SessionClosedBanner session={s} onEdit={() => setCloseWizard(true)} />}
      {/* The day's one intention, pinned at the top all session as a reminder; set in the
          pre-flight, editable in place here. */}
      <DailyIntention date={s.tradingDate} intention={s.plan?.intention ?? null} variant="banner" onMutated={refresh} />
      <TiltBanner session={s} />
      <PreflightGate key={s.tradingDate} session={s} />
      <div className={styles.board}>
        <div className="stack">
          <CooldownTimer session={s} isLive={isLive} />
          <SessionPnlCurve session={s} />
          <TradeFeed session={s} />
        </div>
        <div className="stack">
          <AccountRail session={s} />
          <EconCountdown />
          <SessionStats session={s} />
          {/* `?? []` keeps the card alive if an older API payload (mid-deploy / dev recompile)
              arrives without notes — it degrades to an empty composer instead of crashing. */}
          <DayNotesCard date={s.tradingDate} notes={s.notes ?? []} onMutated={refresh} />
          <MissedTradesCard date={s.tradingDate} />
          <AiInsightsPanel scopeType="day" scopeKey={s.tradingDate} params={{}} />
        </div>
      </div>
      <SessionReview session={s} isLive={isLive} />
    </div>
  );
}

/**
 * Compact econ-release countdown for the live cockpit (§4.3): the next high-impact
 * releases for the trader's countries, with a live "in Xh Ym" ticker to the soonest.
 * Renders nothing when the calendar is empty/unsynced, so the rail stays clean.
 */
function EconCountdown(): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const events = useUpcomingEconEvents(6, true);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const items = events.data ?? [];
  if (items.length === 0) return null;

  const until = (iso: string): string => {
    const mins = Math.max(0, Math.round((new Date(iso).getTime() - nowMs) / 60_000));
    if (mins <= 0) return t('cockpit.econ.now');
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h >= 24) return t('cockpit.econ.inDays', { count: Math.round(h / 24) });
    if (h > 0) return t('cockpit.econ.inHm', { h, m });
    return t('cockpit.econ.inM', { m });
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.econ.title')}</h2>
        <span className="spacer" />
        <span className="badge badge-status">{until(items[0]!.realDateUtc)}</span>
      </div>
      <div className="card-body stack" style={{ gap: 6 }}>
        {items.map((e) => (
          <div key={e.id} className="row" style={{ gap: 8, alignItems: 'baseline' }}>
            <span className={cx('badge', e.importance === 'high' ? 'badge-danger' : 'badge-warning')}>{e.country}</span>
            <span className="subtle" style={{ minWidth: 48 }}>{f.time(e.realDateUtc)}</span>
            <span
              title={e.title}
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {e.title}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

// --- Guided pre-flight (Typeform-style full-page wizard) --------------------

const PREFLIGHT_KEY = 'tj.cockpit.preflight';

/** Whether the guided pre-flight has already been seen/skipped for this session day. */
function preflightSeen(date: string): boolean {
  try {
    return localStorage.getItem(PREFLIGHT_KEY) === date;
  } catch {
    return false;
  }
}
function markPreflightSeen(date: string): void {
  try {
    localStorage.setItem(PREFLIGHT_KEY, date);
  } catch {
    // private mode / storage disabled — the wizard just re-shows next navigation.
  }
}

/**
 * A focused, one-screen-at-a-time pre-flight that takes over the viewport at the
 * start of the day: briefing → last session's worst trade → readiness → pre-market
 * state → intention → rehearse → day plan, then into the live cockpit. Reuses the same
 * form components as the inline gate (which stays for later edits); skip exits to the
 * dashboard at any point.
 */
function CockpitPreflight({ session, onDone }: { session: CockpitSessionDto; onDone: () => void }): JSX.Element {
  const { t } = useTranslation();
  const { replayTrack } = useTour();
  const [step, setStep] = useState(0);
  const INTENTION_FORM_ID = 'cockpit-preflight-intention';
  const REHEARSE_FORM_ID = 'cockpit-preflight-rehearse';
  const PLAN_FORM_ID = 'cockpit-preflight-plan';

  const steps = [
    {
      key: 'briefing',
      title: t('cockpit.preflight.briefing.title'),
      subtitle: t('cockpit.preflight.briefing.subtitle'),
      body: <PreflightBriefing tradingDate={session.tradingDate} />,
    },
    // Only when a previous session actually named a worst trade — never an empty step.
    ...(session.previousWorstTrade
      ? [
          {
            key: 'lastWorst',
            title: t('cockpit.preflight.lastWorst.title'),
            subtitle: t('cockpit.preflight.lastWorst.subtitle'),
            body: <LastSessionWorstTrade worst={session.previousWorstTrade} />,
          },
        ]
      : []),
    {
      key: 'readiness',
      title: t('cockpit.preflight.readiness.title'),
      subtitle: t('cockpit.preflight.readiness.subtitle'),
      body: <ReadinessChecklist session={session} hideHeading />,
    },
    {
      key: 'emotions',
      title: t('cockpit.preflight.emotions.title'),
      subtitle: t('cockpit.preflight.emotions.subtitle'),
      body: <EmotionPicker session={session} period="premarket" title="" hideHeading large />,
    },
    {
      key: 'intention',
      title: t('cockpit.preflight.intention.title'),
      subtitle: t('cockpit.preflight.intention.subtitle'),
      // "Continue" submits this form, saving the intention before advancing to the plan.
      formId: INTENTION_FORM_ID,
      body: <IntentionForm session={session} formId={INTENTION_FORM_ID} hideSubmit onSaved={() => setStep((p) => p + 1)} />,
    },
    {
      key: 'rehearse',
      title: t('cockpit.preflight.rehearse.title'),
      subtitle: t('cockpit.preflight.rehearse.subtitle'),
      formId: REHEARSE_FORM_ID,
      body: <RehearseForm session={session} formId={REHEARSE_FORM_ID} onSaved={() => setStep((p) => p + 1)} />,
    },
    {
      key: 'plan',
      title: t('cockpit.preflight.plan.title'),
      subtitle: t('cockpit.preflight.plan.subtitle'),
      // The wizard's "Start session" submits this form, so the plan saves then the flow ends.
      formId: PLAN_FORM_ID,
      body: <DayPlanForm session={session} hideHeading formId={PLAN_FORM_ID} hideSubmit onSaved={onDone} />,
    },
  ];
  const total = steps.length;
  const isLast = step === total - 1;
  const current = steps[step]!;
  const allReady =
    session.readinessChecks.length > 0 && session.readinessDone.length === session.readinessChecks.length;

  // Escape skips the whole flow — the inline gate still covers later edits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  return (
    <div
      className={styles.preflight}
      data-tour="cockpit-preflight"
      role="dialog"
      aria-modal="true"
      aria-label={t('cockpit.gate.title')}
    >
      <div className={styles.preflightBar} data-tour="cockpit-preflight-bar">
        <div className={styles.preflightDots} aria-hidden>
          {steps.map((st, i) => (
            <span
              key={st.key}
              className={cx(
                styles.preflightDot,
                i === step && styles.preflightDotActive,
                i < step && styles.preflightDotDone,
              )}
            />
          ))}
        </div>
        <span className="spacer" style={{ flex: 1 }} />
        <button
          type="button"
          className={cx('btn btn-sm', styles.preflightHelpBtn)}
          onClick={() => replayTrack('cockpit-preflight')}
          aria-label={t('tour.menu.replayPage')}
          title={t('tour.menu.replayPage')}
        >
          ?
        </button>
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('cockpit.preflight.skip')}
        </button>
      </div>

      {/* `key={step}` remounts the body so it re-runs the entrance animation per step. */}
      <div key={step} className={styles.preflightBody}>
        <div className={styles.preflightStepHead} data-tour="cockpit-preflight-step">
          <span className={styles.preflightStepNum}>{t('cockpit.preflight.progress', { step: step + 1, total })}</span>
          <h2 className={styles.preflightTitle}>
            {current.title}
            {/* A green check pops in on the readiness step once every check is ticked. */}
            {current.key === 'readiness' && allReady && (
              <span className={styles.preflightCheck} aria-hidden>
                ✅
              </span>
            )}
          </h2>
          <p className={styles.preflightSubtitle}>{current.subtitle}</p>
        </div>
        <div className={styles.preflightForm}>{current.body}</div>
      </div>

      <div className={styles.preflightFooter} data-tour="cockpit-preflight-footer">
        <button
          type="button"
          className="btn"
          onClick={() => setStep((p) => Math.max(0, p - 1))}
          disabled={step === 0}
        >
          {t('cockpit.preflight.back')}
        </button>
        <span className="spacer" style={{ flex: 1 }} />
        {/* Always type="button" + onClick (never a submit button) so React can't reuse this
            node as a form-submitter mid-click. A step that carries a `formId` (intention,
            plan) is saved via requestSubmit() — its onSaved then advances (or, on the last
            step, closes the wizard); other steps auto-save on change and just advance. */}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            if (current.formId) {
              (document.getElementById(current.formId) as HTMLFormElement | null)?.requestSubmit();
            } else if (isLast) {
              onDone();
            } else {
              setStep((p) => p + 1);
            }
          }}
        >
          {isLast ? t('cockpit.preflight.start') : t('cockpit.preflight.continue')}
        </button>
      </div>
    </div>
  );
}

/** Whether the current local wall-clock time (in `tz`) has passed "HH:MM". */
function isPastLocalTime(hhmm: string, tz: string): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    const [th, tm] = hhmm.split(':').map(Number) as [number, number];
    return h * 60 + m >= th * 60 + tm;
  } catch {
    return false;
  }
}

/**
 * Auto-runs a day-scope AI check-in when a critical alert fires — gated on the
 * `aiCheckinsEnabled` setting + a configured provider, and only for the live session.
 * Fires at most once per alert; the analysis is deduped server-side by input hash.
 */
function AutoCheckin({ session, isLive }: { session: CockpitSessionDto; isLive: boolean }): null {
  const { settings } = useSettings();
  const queryClient = useQueryClient();
  const fired = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isLive || !settings.aiConfigured || !settings.cockpit.aiCheckinsEnabled) return;
    const fresh = session.alerts.filter((a) => a.severity === 'critical' && !fired.current.has(a.id));
    if (fresh.length === 0) return;
    fresh.forEach((a) => fired.current.add(a.id));
    void api
      .analyzeAi({ scopeType: 'day', scopeKey: session.tradingDate })
      .then(() => queryClient.invalidateQueries({ queryKey: ['aiAnalyses', 'day', session.tradingDate] }))
      .catch(() => {
        // best-effort — a failed auto-check-in is silent; the manual button still works.
      });
  }, [session.alerts, session.tradingDate, isLive, settings, queryClient]);

  return null;
}

/** Invalidate the live session so a mutation's effect shows immediately. */
function useRefreshSession(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
}

const SEVERITY_CLASS: Record<CockpitAlertDto['severity'], string | undefined> = {
  info: styles.alertInfo,
  warning: styles.alertWarning,
  critical: styles.alertCritical,
};

const SEVERITY_RANK: Record<CockpitAlertDto['severity'], number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

interface GroupedCockpitAlert {
  key: string;
  alertIds: string[];
  severity: CockpitAlertDto['severity'];
  accounts: string[];
  /** One representative alert per distinct alert type in this group. */
  items: CockpitAlertDto[];
  ifThenResponses: string[];
}

/**
 * Collapse per-account alert rows into decision-level (for trade-linked alerts) or
 * rule-level (for session state alerts) banners so a 7-account copy burst shows ONE
 * banner and dismisses in ONE click.
 */
function groupCockpitAlerts(alerts: readonly CockpitAlertDto[]): GroupedCockpitAlert[] {
  const byKey = new Map<string, CockpitAlertDto[]>();
  for (const a of alerts) {
    const key = a.decisionId
      ? `dec:${a.decisionId}`
      : a.tradeId === null
        ? `state:${a.type}`
        : `alert:${a.id}`;
    const list = byKey.get(key);
    if (list) list.push(a);
    else byKey.set(key, [a]);
  }

  const groups: GroupedCockpitAlert[] = [];
  for (const [key, members] of byKey) {
    let severity: CockpitAlertDto['severity'] = 'info';
    const accountSet = new Set<string>();
    const byType = new Map<CockpitAlertDto['type'], CockpitAlertDto>();
    const ifThenSet = new Set<string>();

    for (const m of members) {
      if (SEVERITY_RANK[m.severity] > SEVERITY_RANK[severity]) severity = m.severity;
      if (m.accountIdentifier) accountSet.add(m.accountIdentifier);
      if (!byType.has(m.type)) byType.set(m.type, m);
      if (m.ifThenResponse) ifThenSet.add(m.ifThenResponse);
    }

    groups.push({
      key,
      alertIds: members.map((m) => m.id),
      severity,
      accounts: [...accountSet],
      items: [...byType.values()],
      ifThenResponses: [...ifThenSet],
    });
  }
  return groups;
}

// --- Tilt banner (active alerts + lockout summary + notification opt-in) -----

function TiltBanner({ session }: { session: CockpitSessionDto }): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const { maskAccount, maskMessage } = usePrivacy();
  const unacked = useMemo(() => session.alerts.filter((a) => !a.acknowledgedAt), [session.alerts]);
  const groups = useMemo(() => groupCockpitAlerts(unacked), [unacked]);
  const locked = session.accounts.filter((a) => a.lockedOut);

  const ackBatch = useMutation({
    mutationFn: (ids: string[]) => api.acknowledgeAlerts(ids),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  if (groups.length === 0 && locked.length === 0) return null;

  return (
    // Live region so assistive tech announces alerts as they fire; critical ones interrupt.
    <div className="stack" aria-live="assertive" aria-relevant="additions">
      {locked.length > 0 && (
        <div className={cx('card', styles.lockBanner)}>
          <strong>{t('cockpit.locked.summary', { count: locked.length })}</strong>
          <span className="subtle">{locked.map((a) => maskAccount(a.identifier)).join(', ')}</span>
        </div>
      )}
      {groups.map((g) => {
        const isMultiAccount = g.accounts.length > 1;
        const accountsLabel = t('cockpit.alert.accountsCount', { count: g.accounts.length });
        const accountsTooltip = g.accounts.map((a) => maskAccount(a)).join(', ');
        return (
          <div
            key={g.key}
            className={cx('card', styles.alert, SEVERITY_CLASS[g.severity])}
            role={g.severity === 'critical' ? 'alert' : 'status'}
          >
            <span className={styles.alertSeverity}>{t(`cockpit.severity.${g.severity}`)}</span>
            <span className={styles.alertBody}>
              {g.items.map((a) => {
                const baseMsg = isMultiAccount && a.message.data && 'account' in a.message.data
                  ? { ...a.message, data: { ...a.message.data, account: accountsLabel } }
                  : maskMessage(a.message);
                return (
                  <span key={a.id} className={styles.alertText}>
                    {f.message(baseMsg)}
                  </span>
                );
              })}
              {/* The trader's own pre-committed response(s), fired at the trigger moment. */}
              {g.ifThenResponses.map((resp) => (
                <span key={resp} className={styles.alertResponse}>
                  {t('cockpit.alert.ifThen')} “{resp}”
                </span>
              ))}
            </span>
            {isMultiAccount && (
              <span className={cx('badge', styles.alertAccountsBadge)} title={accountsTooltip}>
                {accountsLabel}
              </span>
            )}
            <span className="spacer" />
            <button
              className="btn btn-sm"
              disabled={ackBatch.isPending}
              onClick={() => ackBatch.mutate(g.alertIds)}
            >
              {t('cockpit.alert.dismiss')}
            </button>
          </div>
        );
      })}
      <div className={styles.alertFooter}>
        <NotificationToggle />
        {groups.length > 1 && (
          <>
            <span className="spacer" />
            <button
              className="btn btn-sm"
              disabled={ackBatch.isPending}
              onClick={() => ackBatch.mutate(unacked.map((a) => a.id))}
            >
              {t('cockpit.alert.dismissAll', { count: groups.length })}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/** A one-click opt-in to browser notifications, so alerts reach the trader off-tab. */
function NotificationToggle(): JSX.Element | null {
  const { t } = useTranslation();
  const supported = typeof Notification !== 'undefined';
  const [perm, setPerm] = useState<NotificationPermission | null>(supported ? Notification.permission : null);
  if (!supported || perm === 'granted' || perm === 'denied') return null;
  return (
    <div>
      <button
        className="btn btn-sm"
        onClick={() => void Notification.requestPermission().then(setPerm)}
      >
        {t('cockpit.notify.enable')}
      </button>
    </div>
  );
}

// --- Pre-flight gate --------------------------------------------------------

/** Whether the trader has already saved any pre-flight data for this session day. */
function hasSavedPreflight(session: CockpitSessionDto): boolean {
  if (session.readinessDone.length > 0) return true;
  if (session.emotions.premarket.length > 0) return true;
  const plan = session.plan;
  if (!plan) return false;
  return (
    Boolean(plan.bias?.trim()) ||
    plan.maxTrades != null ||
    Boolean(plan.focusNotes?.trim()) ||
    Boolean(plan.intention?.trim()) ||
    Boolean(plan.premortem?.trim())
  );
}

function PreflightGate({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const doneCount = session.readinessDone.length;
  const total = session.readinessChecks.length;
  // Start collapsed once any pre-flight info is saved for the day; the trader can toggle anytime.
  const [open, setOpen] = useState(() => !hasSavedPreflight(session));

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.gate.title')}</h2>
        {total > 0 && (
          <span className="subtle">{t('cockpit.readiness.progress', { done: doneCount, total })}</span>
        )}
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => setOpen((o) => !o)}>
          {open ? t('cockpit.gate.collapse') : t('cockpit.gate.expand')}
        </button>
      </div>
      {open && (
        <div className="card-body">
          <div className={styles.gateGrid}>
            <ReadinessChecklist session={session} />
            <EmotionPicker session={session} period="premarket" title={t('cockpit.emotions.title')} />
            <DayPlanForm session={session} />
          </div>
        </div>
      )}
    </div>
  );
}

function ReadinessChecklist({
  session,
  hideHeading,
}: {
  session: CockpitSessionDto;
  hideHeading?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const done = new Set(session.readinessDone);

  const save = useMutation({
    mutationFn: (ids: string[]) => api.setDayReadiness(session.tradingDate, ids),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const toggle = (id: string): void => {
    const next = new Set(done);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save.mutate([...next]);
  };

  return (
    <div className="stack">
      {!hideHeading && <h3 className={styles.gateHeading}>{t('cockpit.readiness.title')}</h3>}
      {session.readinessChecks.length === 0 ? (
        <p className="subtle">{t('cockpit.readiness.empty')}</p>
      ) : (
        <ul className={styles.checklist}>
          {session.readinessChecks.map((c) => (
            <li key={c.id}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={done.has(c.id)}
                  disabled={save.isPending}
                  onChange={() => toggle(c.id)}
                />
                <span>{c.label}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Toggleable emotion chips for one period of the session (premarket / midday / endofday). */
function EmotionPicker({
  session,
  period,
  title,
  due,
  hideHeading,
  large,
}: {
  session: CockpitSessionDto;
  period: DayPeriod;
  title: string;
  due?: boolean;
  hideHeading?: boolean;
  /** Larger pills for the immersive pre-flight wizard. */
  large?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const tags = useTags();
  const emotionGroups = groupByValence(sortTags((tags.data ?? []).filter((tg) => tg.type === 'emotion')));
  const emotionCount = emotionGroups.reduce((n, g) => n + g.tags.length, 0);
  const selected = new Set(session.emotions[period].map((e) => e.id));

  const save = useMutation({
    mutationFn: (ids: string[]) => api.setDayEmotions(session.tradingDate, period, ids),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const toggle = (id: string): void => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    save.mutate([...next]);
  };

  return (
    <div className="stack">
      {!hideHeading && (
        <h3 className={styles.gateHeading}>
          {title}
          {due && <span className="badge badge-warning">{t('cockpit.emotions.due')}</span>}
        </h3>
      )}
      {emotionCount > 0 ? (
        <div className={styles.emotionGroups}>
          {emotionGroups.map((group) => (
            <div key={group.valence ?? 'unset'} className={styles.emotionGroup}>
              {/* Labels only earn their space once there is more than one group to tell apart. */}
              {emotionGroups.length > 1 && (
                <span className={styles.emotionGroupLabel}>
                  {t(`tags.valence.${group.valence ?? 'unset'}`)}
                </span>
              )}
              <div className={cx(styles.chips, large && styles.chipsLarge)}>
                {group.tags.map((tg) => {
                  const on = selected.has(tg.id);
                  return (
                    <button
                      key={tg.id}
                      type="button"
                      className={cx(styles.chip, on && styles.chipOn, large && styles.chipLarge)}
                      onClick={() => toggle(tg.id)}
                      disabled={save.isPending}
                      aria-pressed={on}
                    >
                      <span
                        className={styles.chipDot}
                        style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
                      />
                      {tg.name}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      ) : tags.isLoading ? null : (
        <p className="subtle">{t('cockpit.emotions.empty')}</p>
      )}
    </div>
  );
}

const BIAS_OPTIONS = ['', 'long', 'short', 'neutral'] as const;

function DayPlanForm({
  session,
  hideHeading,
  formId,
  hideSubmit,
  onSaved,
}: {
  session: CockpitSessionDto;
  hideHeading?: boolean;
  /** Give the <form> an id so an external button (e.g. the wizard footer) can submit it. */
  formId?: string;
  /** Hide the built-in Save button (when an external control drives the submit). */
  hideSubmit?: boolean;
  /** Called after a successful save — lets the pre-flight wizard advance on save. */
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const plan = session.plan;

  const [bias, setBias] = useState(plan?.bias ?? '');
  const [maxTrades, setMaxTrades] = useState(plan?.maxTrades != null ? String(plan.maxTrades) : '');
  const [focusNotes, setFocusNotes] = useState(plan?.focusNotes ?? '');

  // Re-seed when the server copy changes (e.g. another save or session switch).
  useEffect(() => {
    setBias(plan?.bias ?? '');
    setMaxTrades(plan?.maxTrades != null ? String(plan.maxTrades) : '');
    setFocusNotes(plan?.focusNotes ?? '');
  }, [plan]);

  const save = useMutation({
    mutationFn: (body: UpsertDayPlanDto) => api.upsertDayPlan(session.tradingDate, body),
    onSuccess: async () => {
      await refresh();
      push('success', t('cockpit.plan.saved'));
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    save.mutate({
      bias: bias || null,
      maxTrades: maxTrades.trim() === '' ? null : Math.max(0, Math.floor(Number(maxTrades))),
      focusNotes: focusNotes || null,
    });
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      {!hideHeading && <h3 className={styles.gateHeading}>{t('cockpit.plan.title')}</h3>}
      <div className="field">
        <label htmlFor="ck-bias">{t('cockpit.plan.bias')}</label>
        <select id="ck-bias" className="input" value={bias} onChange={(e) => setBias(e.target.value)}>
          {BIAS_OPTIONS.map((b) => (
            <option key={b || 'none'} value={b}>
              {b ? t(`cockpit.plan.bias.${b}`) : t('cockpit.plan.bias.none')}
            </option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="ck-maxtrades">{t('cockpit.plan.maxTrades')}</label>
        <input
          id="ck-maxtrades"
          type="number"
          min="0"
          className="input"
          value={maxTrades}
          onChange={(e) => setMaxTrades(e.target.value)}
          placeholder={t('cockpit.plan.maxTrades.placeholder')}
        />
      </div>
      <div className="field">
        <label htmlFor="ck-focus">{t('cockpit.plan.focus')}</label>
        <AutoTextarea
          id="ck-focus"
          className="input"
          rows={2}
          value={focusNotes}
          onChange={(e) => setFocusNotes(e.target.value)}
          placeholder={t('cockpit.plan.focus.placeholder')}
        />
      </div>
      {!hideSubmit && (
        <div>
          <button className="btn btn-sm btn-primary" type="submit" disabled={save.isPending}>
            {t('cockpit.plan.save')}
          </button>
        </div>
      )}
    </form>
  );
}

/**
 * The day's single intention (one skill/emotion/improvement) — its own pre-flight step.
 * Mirrors {@link DayPlanForm}'s formId/onSaved contract so the wizard footer can submit it
 * on "Continue". Writes only `intention` (a partial day-plan upsert), leaving the rest of
 * the plan untouched. The persistent edit surface lives in the sticky {@link DailyIntention}
 * banner, so there's no inline Save button here.
 */
function IntentionForm({
  session,
  formId,
  hideSubmit,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  hideSubmit?: boolean;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const [intention, setIntention] = useState(session.plan?.intention ?? '');

  useEffect(() => {
    setIntention(session.plan?.intention ?? '');
  }, [session.plan]);

  const save = useMutation({
    mutationFn: (value: string | null) => api.upsertDayPlan(session.tradingDate, { intention: value }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    save.mutate(intention.trim() ? intention.trim() : null);
  };

  // Yesterday's close-session "carry forward" — offered as today's intention until
  // one is typed, closing the loop between sessions.
  const carry = session.previousCarryForward?.trim();
  const showCarry = !!carry && intention.trim() === '';
  // The week's one focus (from the weekly review) — offered too, so the weekly ritual
  // pre-populates each day. Hidden when it duplicates the carry-forward.
  const weekly = session.weeklyFocus?.trim();
  const showWeekly = !!weekly && intention.trim() === '' && weekly !== carry;

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      {showWeekly && (
        <div className={styles.carryHint}>
          <span className={styles.carryHintQuote}>
            {t('cockpit.preflight.weeklyHint.label')} “{weekly}”
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setIntention(weekly!)}>
            {t('cockpit.preflight.carryHint.use')}
          </button>
        </div>
      )}
      {showCarry && (
        <div className={styles.carryHint}>
          <span className={styles.carryHintQuote}>
            {t('cockpit.preflight.carryHint.label')} “{carry}”
          </span>
          <button type="button" className="btn btn-sm" onClick={() => setIntention(carry)}>
            {t('cockpit.preflight.carryHint.use')}
          </button>
        </div>
      )}
      <div className="field">
        <AutoTextarea
          className="input"
          rows={3}
          value={intention}
          onChange={(e) => setIntention(e.target.value)}
          placeholder={t('cockpit.intention.placeholder')}
          aria-label={t('cockpit.intention.title')}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus the field as the step opens
          autoFocus
        />
      </div>
      {!hideSubmit && (
        <div>
          <button className="btn btn-sm btn-primary" type="submit" disabled={save.isPending}>
            {t('actions.save')}
          </button>
        </div>
      )}
    </form>
  );
}

/**
 * Pre-flight rehearsal + premortem. Rehearses the trader's active if-then
 * intentions ("When X, I will Y" — read at the start so the response is primed for the
 * trigger moment) and captures the day's premortem (how could today go wrong?), graded at
 * the close. The premortem saves on "Continue" via the plan upsert.
 */
function RehearseForm({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const [premortem, setPremortem] = useState(session.plan?.premortem ?? '');
  useEffect(() => {
    setPremortem(session.plan?.premortem ?? '');
  }, [session.plan]);
  const ifThens = (session.ifThens ?? []).filter((i) => i.active);
  // The accumulated best practices — positive reinforcement at the start of the day.
  const bestPractices = useQuery({ queryKey: ['best-practices'], queryFn: () => api.getBestPractices() });
  const practices = (bestPractices.data ?? []).slice(0, 5);

  const save = useMutation({
    mutationFn: (value: string | null) => api.upsertDayPlan(session.tradingDate, { premortem: value }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });
  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    save.mutate(premortem.trim() ? premortem.trim() : null);
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      {practices.length > 0 && (
        <div className="field">
          <span className={styles.gateHeading}>{t('cockpit.preflight.bestPractices')}</span>
          <ul className={styles.rehearseList}>
            {practices.map((p) => (
              <li key={p.id}>{p.answer}</li>
            ))}
          </ul>
        </div>
      )}
      {ifThens.length > 0 && (
        <div className="field">
          <span className={styles.gateHeading}>{t('cockpit.preflight.rehearse.ifThens')}</span>
          <ul className={styles.rehearseList}>
            {ifThens.map((it) => (
              <li key={it.id}>
                <strong>{t('settings.cockpit.ifthen.when', { trigger: t(`leaks.type.${it.trigger}`) })}</strong>{' '}
                {it.response}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="field">
        <label htmlFor="ck-premortem" className={styles.gateHeading}>
          {t('cockpit.preflight.rehearse.premortem')}
        </label>
        <AutoTextarea
          id="ck-premortem"
          className="input"
          rows={3}
          value={premortem}
          onChange={(e) => setPremortem(e.target.value)}
          placeholder={t('cockpit.preflight.rehearse.premortem.placeholder')}
        />
      </div>
    </form>
  );
}

// --- Close-session wizard (the pre-flight's end-of-day mirror) ---------------

/**
 * A focused, one-screen-at-a-time wrap-up that takes over the viewport at the end
 * of the day: recap → end-of-day state → reflection → best & worst trade → grade &
 * labels → carry-forward → AI review, then "Close session" stamps the review closed.
 * Reuses the pre-flight shell (dots, Back/Continue, Esc exits without closing). Every
 * step persists as it goes, so bailing out mid-flow loses nothing.
 */
function CockpitCloseWizard({ session, onDone }: { session: CockpitSessionDto; onDone: () => void }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const { settings } = useSettings();
  const { replayTrack } = useTour();
  const [step, setStep] = useState(0);
  const GOAL_FORM_ID = 'cockpit-close-goal';
  const REFLECT_FORM_ID = 'cockpit-close-reflect';
  const EXCEPTION_FORM_ID = 'cockpit-close-exception';
  const WORST_FORM_ID = 'cockpit-close-worst';
  const CARRY_FORM_ID = 'cockpit-close-carry';

  const close = useMutation({
    mutationFn: () => api.setSessionClosed(session.tradingDate, true),
    onSuccess: () => {
      refresh();
      push('success', t('cockpit.close.closedToast'));
      onDone();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const steps = [
    {
      // The FIRST question — grade the day's focus, closing the carry-forward loop
      // before anything else (Steenbarger: entries must reference prior entries).
      key: 'goal',
      title: t('cockpit.close.goal.title'),
      subtitle: t('cockpit.close.goal.subtitle'),
      // "Continue" submits this form, saving the "why" note before advancing (the
      // met/partial/missed pills save on click, like the grade + emotion chips).
      formId: GOAL_FORM_ID,
      body: <GoalGradeForm session={session} formId={GOAL_FORM_ID} onSaved={() => setStep((p) => p + 1)} />,
    },
    {
      key: 'recap',
      title: t('cockpit.close.recap.title'),
      subtitle: t('cockpit.close.recap.subtitle'),
      body: <CloseRecap session={session} />,
    },
    {
      key: 'emotions',
      title: t('cockpit.close.emotions.title'),
      subtitle: t('cockpit.close.emotions.subtitle'),
      body: <EmotionPicker session={session} period="endofday" title="" hideHeading large />,
    },
    {
      key: 'reflect',
      title: t('cockpit.close.reflect.title'),
      subtitle: t('cockpit.close.reflect.subtitle'),
      // "Continue" submits this form, saving the reflection before advancing.
      formId: REFLECT_FORM_ID,
      body: (
        <SessionReviewForm session={session} formId={REFLECT_FORM_ID} onSaved={() => setStep((p) => p + 1)} />
      ),
    },
    // SMB "one good trade a day" (§4.7): pick the single best-executed trade — only when
    // the session actually closed trades to choose from.
    ...(session.trades.some((tr) => tr.status === 'closed')
      ? [
          {
            key: 'bestTrade',
            title: t('cockpit.close.bestTrade.title'),
            subtitle: t('cockpit.close.bestTrade.subtitle'),
            body: <BestTradePicker session={session} />,
          },
          // The mirror: name the worst trade and write what happened. Tomorrow's pre-flight
          // reads it back, so this is where the "what not to repeat" loop is opened.
          {
            key: 'worstTrade',
            title: t('cockpit.close.worstTrade.title'),
            subtitle: t('cockpit.close.worstTrade.subtitle'),
            // "Continue" submits this form, saving the pick + lesson before advancing.
            formId: WORST_FORM_ID,
            body: <WorstTradePicker session={session} formId={WORST_FORM_ID} onSaved={() => setStep((p) => p + 1)} />,
          },
        ]
      : []),
    // Solution-focused: shown only when the trader AVOIDED a frequent tilt pattern today.
    ...(session.exceptionPrompt
      ? [
          {
            key: 'exception',
            title: t('cockpit.close.exception.title'),
            subtitle: t('cockpit.close.exception.subtitle'),
            formId: EXCEPTION_FORM_ID,
            body: (
              <ExceptionForm session={session} formId={EXCEPTION_FORM_ID} onSaved={() => setStep((p) => p + 1)} />
            ),
          },
        ]
      : []),
    {
      key: 'grade',
      title: t('cockpit.close.grade.title'),
      subtitle: t('cockpit.close.grade.subtitle'),
      body: <GradeAndLabels session={session} />,
    },
    {
      key: 'carry',
      title: t('cockpit.close.carry.title'),
      subtitle: t('cockpit.close.carry.subtitle'),
      formId: CARRY_FORM_ID,
      body: (
        <CarryForwardForm
          session={session}
          formId={CARRY_FORM_ID}
          // With AI off this is the last step: its save flows straight into the close
          // (sequential, so the two review upserts can't race on the same row).
          onSaved={() => (settings.aiConfigured ? setStep((p) => p + 1) : close.mutate())}
        />
      ),
    },
    // Without a configured AI provider the flow simply ends at carry-forward.
    ...(settings.aiConfigured
      ? [
          {
            key: 'ai',
            title: t('cockpit.close.ai.title'),
            subtitle: t('cockpit.close.ai.subtitle'),
            body: <AiInsightsPanel scopeType="day" scopeKey={session.tradingDate} params={{}} />,
          },
        ]
      : []),
  ];
  const total = steps.length;
  const isLast = step === total - 1;
  const current = steps[step]!;

  // Escape exits the wizard WITHOUT closing the session — nothing is lost, every
  // step already saved itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onDone();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDone]);

  return (
    <div
      className={styles.preflight}
      data-tour="cockpit-close"
      role="dialog"
      aria-modal="true"
      aria-label={t('cockpit.close.title')}
    >
      <div className={styles.preflightBar} data-tour="cockpit-close-bar">
        <div className={styles.preflightDots} aria-hidden>
          {steps.map((st, i) => (
            <span
              key={st.key}
              className={cx(
                styles.preflightDot,
                i === step && styles.preflightDotActive,
                i < step && styles.preflightDotDone,
              )}
            />
          ))}
        </div>
        <span className="spacer" style={{ flex: 1 }} />
        <button
          type="button"
          className={cx('btn btn-sm', styles.preflightHelpBtn)}
          onClick={() => replayTrack('cockpit-close')}
          aria-label={t('tour.menu.replayPage')}
          title={t('tour.menu.replayPage')}
        >
          ?
        </button>
        <button type="button" className="btn btn-sm" onClick={onDone}>
          {t('cockpit.close.exit')}
        </button>
      </div>

      {/* `key={step}` remounts the body so it re-runs the entrance animation per step. */}
      <div key={step} className={styles.preflightBody}>
        <div className={styles.preflightStepHead} data-tour="cockpit-close-step">
          <span className={styles.preflightStepNum}>{t('cockpit.preflight.progress', { step: step + 1, total })}</span>
          <h2 className={styles.preflightTitle}>{current.title}</h2>
          <p className={styles.preflightSubtitle}>{current.subtitle}</p>
        </div>
        <div className={styles.preflightForm}>{current.body}</div>
      </div>

      <div className={styles.preflightFooter} data-tour="cockpit-close-footer">
        <button
          type="button"
          className="btn"
          onClick={() => setStep((p) => Math.max(0, p - 1))}
          disabled={step === 0}
        >
          {t('cockpit.preflight.back')}
        </button>
        <span className="spacer" style={{ flex: 1 }} />
        {/* Same contract as the pre-flight footer: always type="button" (see the gotcha
            there). A step carrying a formId is saved via requestSubmit() — its onSaved
            then advances (or, when it's the final step, closes the session); the AI step
            has no form, so "Close session" fires the close directly. */}
        <button
          type="button"
          className="btn btn-primary"
          disabled={close.isPending}
          onClick={() => {
            if (current.formId) {
              (document.getElementById(current.formId) as HTMLFormElement | null)?.requestSubmit();
            } else if (isLast) {
              close.mutate();
            } else {
              setStep((p) => p + 1);
            }
          }}
        >
          {isLast ? t('cockpit.close.finish') : t('cockpit.preflight.continue')}
        </button>
      </div>
    </div>
  );
}

/** Grade → colour tier for the process score (A/B green, C amber, D/F red). */
function scoreTier(grade: SessionGrade): 'good' | 'ok' | 'bad' {
  if (grade === 'A' || grade === 'B') return 'good';
  if (grade === 'C') return 'ok';
  return 'bad';
}
const SCORE_TIER_CLASS: Record<'good' | 'ok' | 'bad', string | undefined> = {
  good: styles.scoreGood,
  ok: styles.scoreOk,
  bad: styles.scoreBad,
};

/**
 * The auto-computed process score — the objective counterpart to the self-grade.
 * Headline number + letter, then a per-dimension breakdown so the
 * number is legible, not a black box. Renders nothing when the score is null (not
 * enough activity, or no dimension applied).
 */
function ExecutionScore({ score, compact }: { score: ExecutionScoreDto | null; compact?: boolean }): JSX.Element | null {
  const { t } = useTranslation();
  if (!score) return null;
  const tierClass = SCORE_TIER_CLASS[scoreTier(score.grade)];

  const headline = (
    <div className={styles.scoreHeadline}>
      <span className={cx(styles.scoreValue, tierClass)}>{score.score}</span>
      <span className={cx(styles.scoreGrade, tierClass)}>{score.grade}</span>
    </div>
  );
  if (compact) return headline;

  return (
    <div className={cx('card', styles.scoreCard)}>
      <div className="card-header">
        <div>
          <h2>{t('cockpit.execScore.title')}</h2>
          <p className="subtle">{t('cockpit.execScore.subtitle')}</p>
        </div>
        {headline}
      </div>
      <div className="card-body">
        <div className={styles.scoreBreakdown}>
          {score.components.map((c) => (
            <div key={c.key} className={styles.scoreRow}>
              <span className={styles.scoreRowLabel}>{t(`cockpit.execScore.component.${c.key}`)}</span>
              <span className={styles.scoreBar} aria-hidden>
                <span
                  className={cx(styles.scoreBarFill, SCORE_TIER_CLASS[c.score >= 80 ? 'good' : c.score >= 60 ? 'ok' : 'bad'])}
                  style={{ width: `${c.score}%` }}
                />
              </span>
              <span className={styles.scoreRowValue}>{c.score}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Read-only recap: the day's headline number + process score + adherence + an unreviewed-trades nudge. */
function CloseRecap({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const { hidePnl } = usePrivacy();
  const cur = session.currency ?? 'USD';
  const unreviewed = session.trades.filter((tr) => tr.status === 'closed' && !tr.reviewed).length;
  const stillOpen = session.trades.filter((tr) => tr.status === 'open').length;

  return (
    <div className="stack">
      <div className={styles.recapNet}>
        <CockpitPnl
          value={session.stats.netPnl}
          currency={cur}
          r={sessionR(session.trades)}
          rEstimated={sessionEstimatedCount(session.trades) > 0}
          rTitle={rTotalTitle(t, sessionEstimatedCount(session.trades))}
        />
      </div>
      {hidePnl && (
        <p className="subtle">{t('cockpit.hidePnl.errors', { count: session.alerts.length })}</p>
      )}
      <ExecutionScore score={session.executionScore} />
      <Adherence session={session} />
      {stillOpen > 0 && (
        <p className={styles.recapWarn}>{t('cockpit.close.recap.stillOpen', { count: stillOpen })}</p>
      )}
      {unreviewed > 0 && (
        <p className={styles.recapWarn}>{t('cockpit.close.recap.unreviewed', { count: unreviewed })}</p>
      )}
    </div>
  );
}

/**
 * The FIRST close-wizard step: grade the day's focus (the pre-flight intention),
 * closing the carry-forward loop. The met/partial/missed pills save on click (like
 * the grade + emotion chips); the "why" note saves on Continue via the formId/onSaved
 * contract. When no intention was set, the goal line degrades to a gentle hint and the
 * note becomes a free reflection — grading stays possible but never demanded.
 */
function GoalGradeForm({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const intention = session.plan?.intention?.trim();
  const goalMet = session.review?.goalMet ?? null;
  const premortem = session.plan?.premortem?.trim();
  const premortemHit = session.review?.premortemHit ?? null;
  const [goalNote, setGoalNote] = useState(session.review?.goalNote ?? '');

  // Re-seed only when the persisted note itself changes — grading the outcome refetches the
  // review, and depending on the whole object would wipe whatever is being typed here.
  const savedGoalNote = session.review?.goalNote ?? '';
  useEffect(() => {
    setGoalNote(savedGoalNote);
  }, [savedGoalNote]);

  const saveGoal = useMutation({
    mutationFn: (outcome: GoalOutcome | null) =>
      api.upsertSessionReview(session.tradingDate, { goalMet: outcome }),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const saveNote = useMutation({
    mutationFn: (value: string | null) => api.upsertSessionReview(session.tradingDate, { goalNote: value }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const savePremortem = useMutation({
    mutationFn: (outcome: GoalOutcome | null) =>
      api.upsertSessionReview(session.tradingDate, { premortemHit: outcome }),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    saveNote.mutate(goalNote.trim() ? goalNote.trim() : null);
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      <div className="field">
        {intention ? (
          <p className={styles.goalIntention}>
            <span className={styles.goalIntentionLabel}>{t('cockpit.close.goal.intentionLabel')}</span>{' '}
            “{intention}”
          </p>
        ) : (
          <p className="subtle">{t('cockpit.close.goal.noIntention')}</p>
        )}
        <div className={styles.gradeRow} role="radiogroup" aria-label={t('cockpit.close.goal.label')}>
          {GOAL_OUTCOMES.map((o) => (
            <button
              key={o}
              type="button"
              role="radio"
              aria-checked={goalMet === o}
              className={cx(styles.goalBtn, goalMet === o && GOAL_BTN_CLASS[o])}
              disabled={saveGoal.isPending}
              // Clicking the active outcome clears it — grading stays optional.
              onClick={() => saveGoal.mutate(goalMet === o ? null : o)}
            >
              {t(`cockpit.close.goal.${o}`)}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor="ck-goalnote">{t('cockpit.close.goal.why')}</label>
        <AutoTextarea
          id="ck-goalnote"
          className="input"
          rows={2}
          value={goalNote}
          onChange={(e) => setGoalNote(e.target.value)}
          placeholder={t('cockpit.close.goal.why.placeholder')}
        />
      </div>
      {/* Grade the pre-flight premortem: did the predicted failure show up? (met = avoided). */}
      {premortem && (
        <div className="field">
          <span className={styles.goalIntentionLabel}>{t('cockpit.close.premortem.label')}</span>
          <p className={styles.goalIntention}>“{premortem}”</p>
          <div className={styles.gradeRow} role="radiogroup" aria-label={t('cockpit.close.premortem.label')}>
            {GOAL_OUTCOMES.map((o) => (
              <button
                key={o}
                type="button"
                role="radio"
                aria-checked={premortemHit === o}
                className={cx(styles.goalBtn, premortemHit === o && GOAL_BTN_CLASS[o])}
                disabled={savePremortem.isPending}
                onClick={() => savePremortem.mutate(premortemHit === o ? null : o)}
              >
                {t(`cockpit.close.premortem.${o}`)}
              </button>
            ))}
          </div>
        </div>
      )}
    </form>
  );
}

/**
 * The guided reflection: three prompts + the free-form final note. Mirrors
 * {@link DayPlanForm}'s formId/onSaved contract so the wizard footer submits it on
 * "Continue"; a partial upsert writes just these four fields.
 */
function SessionReviewForm({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const review = session.review;

  const [wentWell, setWentWell] = useState(review?.wentWell ?? '');
  const [toImprove, setToImprove] = useState(review?.toImprove ?? '');
  const [followedPlan, setFollowedPlan] = useState(review?.followedPlan ?? '');
  const [reflection, setReflection] = useState(review?.reflection ?? '');

  // Re-seed when the server copy changes (e.g. reopening the wizard after edits).
  useEffect(() => {
    setWentWell(review?.wentWell ?? '');
    setToImprove(review?.toImprove ?? '');
    setFollowedPlan(review?.followedPlan ?? '');
    setReflection(review?.reflection ?? '');
  }, [review]);

  const save = useMutation({
    mutationFn: (body: UpsertSessionReviewDto) => api.upsertSessionReview(session.tradingDate, body),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    save.mutate({
      wentWell: wentWell || null,
      toImprove: toImprove || null,
      followedPlan: followedPlan || null,
      reflection: reflection || null,
    });
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor="ck-wentwell">{t('cockpit.close.reflect.wentWell')}</label>
        <AutoTextarea
          id="ck-wentwell"
          className="input"
          rows={2}
          value={wentWell}
          onChange={(e) => setWentWell(e.target.value)}
          placeholder={t('cockpit.close.reflect.wentWell.placeholder')}
        />
      </div>
      <div className="field">
        <label htmlFor="ck-toimprove">{t('cockpit.close.reflect.toImprove')}</label>
        <AutoTextarea
          id="ck-toimprove"
          className="input"
          rows={2}
          value={toImprove}
          onChange={(e) => setToImprove(e.target.value)}
          placeholder={t('cockpit.close.reflect.toImprove.placeholder')}
        />
      </div>
      <div className="field">
        <label htmlFor="ck-followedplan">{t('cockpit.close.reflect.followedPlan')}</label>
        <AutoTextarea
          id="ck-followedplan"
          className="input"
          rows={2}
          value={followedPlan}
          onChange={(e) => setFollowedPlan(e.target.value)}
          placeholder={t('cockpit.close.reflect.followedPlan.placeholder')}
        />
      </div>
      <div className="field">
        <label htmlFor="ck-reflection">{t('cockpit.close.reflect.note')}</label>
        <AutoTextarea
          id="ck-reflection"
          className="input"
          rows={4}
          value={reflection}
          onChange={(e) => setReflection(e.target.value)}
          placeholder={t('cockpit.close.reflect.note.placeholder')}
        />
      </div>
    </form>
  );
}

/**
 * Self-grade (A–F) + session-label tags. Both save on click (like the emotion
 * chips), so this step needs no form/Continue plumbing.
 */
function GradeAndLabels({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const tags = useTags();
  const sessionTags = (tags.data ?? [])
    .filter((tg) => tg.type === 'session')
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  // `?? []` guards a stale/mid-deploy session payload without the field (same as DayNotesCard).
  const selected = new Set((session.sessionTags ?? []).map((tg) => tg.id));
  const grade = session.review?.grade ?? null;

  const saveGrade = useMutation({
    mutationFn: (g: SessionGrade | null) => api.upsertSessionReview(session.tradingDate, { grade: g }),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const saveTags = useMutation({
    mutationFn: (ids: string[]) => api.setSessionTags(session.tradingDate, ids),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const toggleTag = (id: string): void => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    saveTags.mutate([...next]);
  };

  return (
    <div className="stack">
      <div className="field">
        <span className={styles.gateHeading}>{t('cockpit.close.grade.label')}</span>
        <div className={styles.gradeRow} role="radiogroup" aria-label={t('cockpit.close.grade.label')}>
          {SESSION_GRADES.map((g) => (
            <button
              key={g}
              type="button"
              role="radio"
              aria-checked={grade === g}
              className={cx(styles.gradeBtn, grade === g && styles.gradeBtnOn)}
              disabled={saveGrade.isPending}
              // Clicking the active grade clears it — grading stays optional.
              onClick={() => saveGrade.mutate(grade === g ? null : g)}
            >
              {g}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <span className={styles.gateHeading}>{t('cockpit.close.tags.label')}</span>
        {sessionTags.length > 0 ? (
          <div className={cx(styles.chips, styles.chipsLarge)}>
            {sessionTags.map((tg) => {
              const on = selected.has(tg.id);
              return (
                <button
                  key={tg.id}
                  type="button"
                  className={cx(styles.chip, on && styles.chipOn, styles.chipLarge)}
                  onClick={() => toggleTag(tg.id)}
                  disabled={saveTags.isPending}
                  aria-pressed={on}
                >
                  <span
                    className={styles.chipDot}
                    style={{ backgroundColor: tg.color ?? 'var(--color-text-subtle)' }}
                  />
                  {tg.name}
                </button>
              );
            })}
          </div>
        ) : tags.isLoading ? null : (
          <p className="subtle">{t('cockpit.close.tags.empty')}</p>
        )}
      </div>
    </div>
  );
}

/** The one lesson/intention to carry into the next session (pre-seeds tomorrow's pre-flight). */
function CarryForwardForm({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const [carryForward, setCarryForward] = useState(session.review?.carryForward ?? '');

  useEffect(() => {
    setCarryForward(session.review?.carryForward ?? '');
  }, [session.review]);

  const save = useMutation({
    mutationFn: (value: string | null) => api.upsertSessionReview(session.tradingDate, { carryForward: value }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    save.mutate(carryForward.trim() ? carryForward.trim() : null);
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      <div className="field">
        <AutoTextarea
          className="input"
          rows={3}
          value={carryForward}
          onChange={(e) => setCarryForward(e.target.value)}
          placeholder={t('cockpit.close.carry.placeholder')}
          aria-label={t('cockpit.close.carry.title')}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus the field as the step opens
          autoFocus
        />
      </div>
    </form>
  );
}

/**
 * The session's closed trades ordered BEST-executed first — most profitable, then the most
 * of the available move captured (MFE efficiency), then the least adverse heat sat through.
 * The worst picker renders this same list reversed, so the two halves of the ritual are
 * guaranteed to agree on which trade was the day's standout in either direction.
 */
function useRankedClosedTrades(session: CockpitSessionDto): CockpitTradeDto[] {
  return useMemo(() => {
    const closed = session.trades.filter((tr) => tr.status === 'closed');
    const byId = new Map(closed.map((tr) => [tr.id, tr]));
    return rankTradeQuality(
      closed.map((tr) => ({
        id: tr.id,
        pnl: tradePnl(tr),
        mfeEfficiency: tr.mfeEfficiency,
        maeUsd: tr.maeUsd,
      })),
    ).map((r) => byId.get(r.id)!);
  }, [session.trades]);
}

/**
 * SMB "one good trade a day": the close-wizard step where the trader picks the
 * session's single best-EXECUTED trade (process, not P/L). One per day — clicking the current
 * pick again clears it. Skipping is fine; it's a ritual, never required.
 *
 * Ordered by {@link rankTradeQuality} rather than by clock, so the trades most worth a look
 * are at the top; each card expands into its chart in place.
 */
function BestTradePicker({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const ranked = useRankedClosedTrades(session);
  const selected = session.review?.bestTradeId ?? null;

  const save = useMutation({
    mutationFn: (bestTradeId: string | null) => api.upsertSessionReview(session.tradingDate, { bestTradeId }),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  return (
    <div className={styles.bestTradeList}>
      {ranked.map((tr, i) => (
        <TradePickCard
          key={tr.id}
          trade={tr}
          tone="best"
          selected={tr.id === selected}
          onToggle={() => save.mutate(tr.id === selected ? null : tr.id)}
          hint={i === 0 ? t('cockpit.close.bestTrade.topRanked') : undefined}
          disabled={save.isPending}
        />
      ))}
    </div>
  );
}

/** Realized P/L of a closed trade (net when priced, else gross, else flat). */
function tradePnl(tr: CockpitTradeDto): number {
  return tr.netPnl ?? tr.grossPnl ?? 0;
}

/**
 * The best-trade ritual's mirror: the close-wizard step where the trader
 * names the session's WORST trade and writes what actually happened. The list is ordered
 * worst-first and the day's biggest loss is pre-selected (locally — nothing is written
 * until Continue), so the common case is a single keystroke into the note. Any notes the
 * trader already left ON that trade can be pulled into the lesson with one click, and both
 * the pick and the lesson are replayed in tomorrow's pre-flight.
 *
 * Nothing here is required: clearing the pick and leaving the note blank simply skips.
 */
function WorstTradePicker({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();

  // The best-first ranking read backwards — worst-executed at the top, where this step
  // wants the eye to land.
  const ranked = useRankedClosedTrades(session).slice().reverse();
  // Only ever auto-point at an actual LOSS: on an all-green day "worst" is a judgement
  // call about execution, and guessing it would put words in the trader's mouth.
  const worst = ranked[0];
  const autoPick = worst && tradePnl(worst) < 0 ? worst.id : null;
  const savedId = session.review?.worstTradeId ?? null;
  const savedNote = session.review?.worstTradeNote ?? null;

  const [selected, setSelected] = useState<string | null>(savedId ?? autoPick);
  const [note, setNote] = useState(savedNote ?? '');
  // Re-sync only when the STORED review changes (same contract as the carry-forward
  // field). The auto-suggestion is a mount-time seed and deliberately absent here: the
  // session re-fetches on every trade event, and re-deriving it mid-step would overwrite
  // a lesson the trader is still typing the moment another trade closes.
  useEffect(() => {
    setSelected(savedId);
    setNote(savedNote ?? '');
  }, [savedId, savedNote]);

  // What the trader wrote ON the trade, in the moment — offered as a starting point for
  // the lesson. Only fetched once a pick with notes exists (the feed carries just a count).
  const picked = ranked.find((tr) => tr.id === selected);
  const tradeNotes = useTradeNotes(picked && picked.noteCount > 0 ? picked.id : null);
  const pulled = tradeNotes.data ?? [];

  const save = useMutation({
    mutationFn: () =>
      api.upsertSessionReview(session.tradingDate, {
        worstTradeId: selected,
        worstTradeNote: note.trim() ? note.trim() : null,
      }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    // Nothing picked, nothing written, and nothing stored to clear ⇒ a pure skip.
    if (!selected && !note.trim() && !savedId && !savedNote) onSaved?.();
    else save.mutate();
  };

  // Append rather than overwrite: pulling in a second note (or one written after the
  // lesson was started) must never silently drop what's already in the field.
  const pullIn = (body: string): void =>
    setNote((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${body}` : body));

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      <div className={styles.bestTradeList}>
        {ranked.map((tr, i) => (
          <TradePickCard
            key={tr.id}
            trade={tr}
            tone="worst"
            selected={tr.id === selected}
            onToggle={() => setSelected(tr.id === selected ? null : tr.id)}
            hint={i === 0 ? t('cockpit.close.worstTrade.topRanked') : undefined}
          />
        ))}
      </div>

      {pulled.length > 0 && (
        <div className="stack">
          <span className={styles.goalIntentionLabel}>{t('cockpit.close.worstTrade.fromTrade')}</span>
          {pulled.map((n) => (
            <div key={n.id} className={styles.carryHint}>
              <span className={styles.carryHintQuote}>“{n.body}”</span>
              <button type="button" className="btn btn-sm" onClick={() => pullIn(n.body)}>
                {t('cockpit.close.worstTrade.pullIn')}
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="field">
        <AutoTextarea
          className="input"
          rows={4}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('cockpit.close.worstTrade.placeholder')}
          aria-label={t('cockpit.close.worstTrade.noteLabel')}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus the field as the step opens
          autoFocus
        />
      </div>
    </form>
  );
}

/**
 * The closing loop's other half: the last session's worst trade, replayed as a pre-flight
 * step before the first entry of today. Read-only on purpose — this step is for reading,
 * not writing: the lesson was already written at the close, and the trade's own
 * in-the-moment notes sit beside it. Only rendered when a previous session named one.
 */
function LastSessionWorstTrade({ worst }: { worst: PreviousWorstTradeDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const trade = worst.trade;

  // The same "weekday, long date" label the calendar-day header uses. The value is a plain
  // session day, so it's read as UTC midnight — a local parse would shift it a day.
  const dateLabel = new Intl.DateTimeFormat(settings.locale, {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(`${worst.tradingDate}T00:00:00Z`));

  return (
    <div className="stack">
      <span className={styles.goalIntentionLabel}>
        {t('cockpit.preflight.lastWorst.from', { date: dateLabel })}
      </span>

      {trade ? (
        <Link to={`/trades/${trade.id}`} className={cx(styles.bestTradeRow, styles.worstTradeRowOn)}>
          <span aria-hidden>◆</span>
          <strong>{trade.symbolRoot}</strong>
          <span className="subtle">{t(`direction.${trade.direction}`)}</span>
          {trade.closedAtUtc && <span className="subtle">{f.time(trade.closedAtUtc)}</span>}
          <span className="spacer" style={{ flex: 1 }} />
          <CockpitPnl value={trade.netPnl ?? trade.grossPnl} currency={trade.currency} r={trade.rMultiple} />
        </Link>
      ) : (
        // The trade was removed since (re-import, purge) — the lesson still stands alone.
        <p className="subtle">{t('cockpit.preflight.lastWorst.tradeGone')}</p>
      )}

      {worst.note ? (
        <p className={styles.goalIntention}>“{worst.note}”</p>
      ) : (
        <p className="subtle">{t('cockpit.preflight.lastWorst.noNote')}</p>
      )}

      {worst.tradeNotes.length > 0 && (
        <div className="stack">
          <span className={styles.goalIntentionLabel}>{t('cockpit.preflight.lastWorst.inTheMoment')}</span>
          {worst.tradeNotes.map((n) => (
            <div key={n.id} className={styles.carryHint}>
              <span className={styles.carryHintQuote}>“{n.body}”</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Solution-focused exception capture: shown only when the trader avoided a
 * historically-frequent tilt pattern today. Asks what they did instead and files it into the
 * best-practices checklist. Leaving it blank simply skips (never nags a non-answer).
 */
function ExceptionForm({
  session,
  formId,
  onSaved,
}: {
  session: CockpitSessionDto;
  formId?: string;
  onSaved?: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const patternType = session.exceptionPrompt;
  const prompt = patternType ? t(`cockpit.exception.${patternType}`) : '';
  const [answer, setAnswer] = useState('');

  const save = useMutation({
    mutationFn: () =>
      api.saveException({ tradingDate: session.tradingDate, patternType: patternType!, prompt, answer: answer.trim() }),
    onSuccess: () => {
      refresh();
      onSaved?.();
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const submit = (e: React.FormEvent): void => {
    e.preventDefault();
    if (answer.trim()) save.mutate();
    else onSaved?.(); // blank ⇒ skip, no note saved
  };

  return (
    <form id={formId} className="stack" onSubmit={submit}>
      <p className={styles.goalIntention}>{prompt}</p>
      <div className="field">
        <AutoTextarea
          className="input"
          rows={3}
          value={answer}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder={t('cockpit.close.exception.placeholder')}
          aria-label={prompt}
          // eslint-disable-next-line jsx-a11y/no-autofocus -- focus the field as the step opens
          autoFocus
        />
      </div>
    </form>
  );
}

/**
 * The calm green "session closed" banner: the sign-off state, with the grade,
 * labels, and reflection excerpt at a glance. Reopen clears the closed stamp for
 * further edits; Edit relaunches the wizard over the closed review.
 */
function SessionClosedBanner({
  session,
  onEdit,
}: {
  session: CockpitSessionDto;
  onEdit: () => void;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const review = session.review;

  const reopen = useMutation({
    mutationFn: () => api.setSessionClosed(session.tradingDate, false),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  return (
    <div className={cx('card', styles.closedBanner)}>
      <span className={styles.closedCheck}>✓ {t('cockpit.close.closed')}</span>
      {review?.closedAt && (
        <span className="subtle">{t('cockpit.close.closedAt', { time: f.time(review.closedAt) })}</span>
      )}
      {review?.grade && <span className="badge">{t('cockpit.close.gradeBadge', { grade: review.grade })}</span>}
      {review?.goalMet && (
        <span className={cx('badge', GOAL_BADGE_CLASS[review.goalMet])}>
          {t('cockpit.close.goal.badge', { outcome: t(`cockpit.close.goal.${review.goalMet}`) })}
        </span>
      )}
      {(session.sessionTags ?? []).map((tg) => (
        <span key={tg.id} className="badge">
          {tg.name}
        </span>
      ))}
      <span className="spacer" />
      <button className="btn btn-sm" onClick={onEdit}>
        {t('cockpit.close.edit')}
      </button>
      <button className="btn btn-sm" disabled={reopen.isPending} onClick={() => reopen.mutate()}>
        {t('cockpit.close.reopen')}
      </button>
      {review?.reflection && <p className={styles.closedExcerpt}>“{review.reflection}”</p>}
    </div>
  );
}

// --- Live board -------------------------------------------------------------

/** Long-form session day for card headers (e.g. "Thursday, December 3, 2026"). */
function sessionDateLabel(tradingDate: string, locale: string): string {
  // Plain session day, read as UTC midnight so a local parse can't shift it a day.
  return new Intl.DateTimeFormat(locale, {
    timeZone: 'UTC',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(`${tradingDate}T00:00:00Z`));
}

function SessionStats({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { settings } = useSettings();
  const st = session.stats;
  const cur = session.currency ?? 'USD';
  const dateLabel = sessionDateLabel(session.tradingDate, settings.locale);
  const execScore = session.executionScore;
  const execScoreTitle = execScore
    ? execScore.components
        .map((c) => `${t(`cockpit.execScore.component.${c.key}`)}: ${c.score}`)
        .join(' · ')
    : undefined;
  const streak = st.currentStreak ?? 0;
  // Excursion needs market data, so the extremes can be drawn from a subset of the closed
  // trades — flag the shortfall inline rather than let a partial max read as the session's.
  const coverage =
    st.excursionTrades < st.tradeCount ? (
      <span className="subtle">
        {' '}
        {t('cockpit.stat.excursionCoverage', { n: st.excursionTrades, total: st.tradeCount })}
      </span>
    ) : null;
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.stats.title')}</h2>
        <span className="subtle">{dateLabel}</span>
      </div>
      <div className="card-body">
        <div className="stat-grid">
          <Stat label={t('cockpit.stat.net')} node={
              <CockpitPnl
                value={st.netPnl}
                currency={cur}
                r={sessionR(session.trades)}
                rEstimated={sessionEstimatedCount(session.trades) > 0}
                rTitle={rTotalTitle(t, sessionEstimatedCount(session.trades))}
              />
            } />
          <Stat
            label={t('cockpit.stat.processScore')}
            node={
              execScore ? (
                <span className={SCORE_TIER_CLASS[scoreTier(execScore.grade)]} title={execScoreTitle}>
                  {execScore.score} {execScore.grade}
                </span>
              ) : (
                <Dash />
              )
            }
          />
          <Stat label={t('cockpit.stat.trades')} value={f.number(st.tradeCount)} />
          <Stat
            label={t('cockpit.stat.currentStreak')}
            node={
              streak > 0 ? (
                <span className="pnl-positive">{t('cockpit.stat.streakWin', { count: streak })}</span>
              ) : streak < 0 ? (
                <span className="pnl-negative">{t('cockpit.stat.streakLoss', { count: -streak })}</span>
              ) : (
                <Dash />
              )
            }
          />
          <Stat label={t('cockpit.stat.winRate')} value={f.percent(st.winRate)} />
          <Stat
            label={t('cockpit.stat.profitFactor')}
            value={st.profitFactor != null ? f.number(st.profitFactor, 2) : '—'}
          />
          <Stat
            label={t('cockpit.stat.avgTradePnl')}
            node={st.tradeCount > 0 ? <CockpitPnl value={st.expectancy} currency={cur} /> : <Dash />}
          />
          <Stat
            label={t('cockpit.stat.avgMfe')}
            info="info.cockpit.avgMfe"
            node={
              st.avgMfeUsd != null ? (
                <>
                  <CockpitPnl value={st.avgMfeUsd} currency={cur} />
                  {coverage}
                </>
              ) : (
                <Dash />
              )
            }
          />
          <Stat
            label={t('cockpit.stat.maxTradePnl')}
            node={st.maxTradePnl != null ? <CockpitPnl value={st.maxTradePnl} currency={cur} /> : <Dash />}
          />
          <Stat
            label={t('cockpit.stat.minTradePnl')}
            node={st.minTradePnl != null ? <CockpitPnl value={st.minTradePnl} currency={cur} /> : <Dash />}
          />
          <Stat label={t('cockpit.stat.runUp')} node={<CockpitPnl value={st.maxRunUp} currency={cur} />} />
          <Stat label={t('cockpit.stat.runDown')} node={<CockpitPnl value={-st.maxRunDown} currency={cur} />} />
          <Stat
            label={t('cockpit.stat.maxMfe')}
            info="info.cockpit.excursion"
            node={
              st.maxMfeUsd !== null ? (
                <>
                  <CockpitPnl value={st.maxMfeUsd} currency={cur} />
                  {coverage}
                </>
              ) : (
                <Dash />
              )
            }
          />
          <Stat
            label={t('cockpit.stat.maxMae')}
            info="info.cockpit.excursion"
            node={
              st.maxMaeUsd !== null ? (
                <>
                  <CockpitPnl value={-st.maxMaeUsd} currency={cur} />
                  {coverage}
                </>
              ) : (
                <Dash />
              )
            }
          />
          <Stat
            label={t('cockpit.stat.avgPostMfe')}
            node={
              st.avgPostExitMfeUsd != null ? (
                <CockpitPnl value={st.avgPostExitMfeUsd} currency={cur} />
              ) : (
                <Dash />
              )
            }
          />
          <Stat
            label={t('cockpit.stat.maxPostMfe')}
            node={
              st.maxPostExitMfeUsd != null ? (
                <CockpitPnl value={st.maxPostExitMfeUsd} currency={cur} />
              ) : (
                <Dash />
              )
            }
          />
          <Stat label={t('cockpit.stat.volume')} value={f.number(st.totalVolume)} />
          <Stat
            label={t('cockpit.stat.commissions')}
            node={<CockpitPnl value={-(st.totalCommission + st.totalFees)} currency={cur} />}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Cooldown warm-up gate (mirrors the server-side cooldown_violation gate): no threshold
 * set ⇒ always open, otherwise only once enough trades have closed this session. Lets
 * scalpers skip the cooldown until they've warmed up.
 */
function cooldownGateOpen(closedCount: number, minTrades: number): boolean {
  return minTrades <= 0 || closedCount >= minTrades;
}

/**
 * Size of the current "set" of trades — the trailing run of `ordered` (ascending by time)
 * where consecutive trades are separated by less than `breakMs` of idle time (close → next
 * open). breakMs <= 0 ⇒ no reset, so every trade counts. Mirrors the server-side helper.
 */
function currentSetCount(ordered: { open: number; close: number }[], breakMs: number): number {
  if (ordered.length === 0) return 0;
  if (breakMs <= 0) return ordered.length;
  let count = 1;
  for (let i = ordered.length - 1; i > 0; i--) {
    if (ordered[i]!.open - ordered[i - 1]!.close >= breakMs) break;
    count++;
  }
  return count;
}

/** Display form of a duration for the minutes input: 300 → "5", 90 → "1.5". */
function minutesLabel(seconds: number): string {
  const m = seconds / 60;
  return String(Number.isInteger(m) ? m : Math.round(m * 10) / 10);
}

function CooldownTimer({ session, isLive }: { session: CockpitSessionDto; isLive: boolean }): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const lastCloseMs = useMemo(() => {
    const closes = session.trades
      .filter((tr) => tr.closedAtUtc)
      .map((tr) => new Date(tr.closedAtUtc as string).getTime());
    return closes.length ? Math.max(...closes) : null;
  }, [session.trades]);

  // Warm-up count over the session's closed trades (across accounts, matching the
  // session-wide clock), reset after a trading break — gates the cooldown until warmed up.
  const setCount = useMemo(() => {
    const closed = session.trades
      .filter((tr) => tr.status === 'closed' && tr.closedAtUtc)
      .map((tr) => ({ open: new Date(tr.openedAtUtc).getTime(), close: new Date(tr.closedAtUtc as string).getTime() }))
      .sort((a, b) => a.close - b.close);
    return currentSetCount(closed, session.cooldownResetBreakMin * 60_000);
  }, [session.trades, session.cooldownResetBreakMin]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Optional breath-pacer (§4.8): a paced-breathing exercise the trader can run during the
  // cooldown; on finishing it re-presents their if-then plans (Tendler sequencing).
  const [breathing, setBreathing] = useState(false);
  const activeIfThens = useMemo(() => (session.ifThens ?? []).filter((i) => i.active), [session.ifThens]);
  const breatheButton = (
    <button className="btn btn-sm" onClick={() => setBreathing((v) => !v)} aria-pressed={breathing}>
      {t('cockpit.breathe.start')}
    </button>
  );
  const pacerCard = breathing && (
    <div className="card">
      <BreathPacer ifThens={activeIfThens} onClose={() => setBreathing(false)} />
    </div>
  );

  // The manually-started timer (`?? null` guards a stale/mid-deploy payload). It
  // REPLACED whatever was running, so while active it takes precedence over the
  // automatic post-close clock.
  const manual = session.manualCooldown ?? null;
  const manualEndMs = manual ? new Date(manual.endsAtUtc).getTime() : null;
  const manualActive = manualEndMs != null && manualEndMs > now;

  // The minutes field drives start/restart; seeded from the last manual duration,
  // else the configured automatic cooldown.
  const [minutes, setMinutes] = useState(() => minutesLabel(manual?.seconds ?? session.cooldownSec));
  useEffect(() => {
    if (manual) setMinutes(minutesLabel(manual.seconds));
  }, [manual]);

  const start = useMutation({
    mutationFn: (seconds: number) => api.startCooldown(seconds),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });
  const stop = useMutation({
    mutationFn: () => api.stopCooldown(),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const startFromInput = (): void => {
    const m = Number(minutes.replace(',', '.'));
    if (!Number.isFinite(m) || m <= 0) return;
    start.mutate(Math.max(1, Math.round(m * 60)));
  };

  // Manual first; else the automatic post-close clock (behind its warm-up gate).
  let remaining = 0;
  let mode: 'manual' | 'auto' | null = null;
  // WHY the clock is running. A manual timer carries the reason attributed when it
  // was started (the loudest live alert, else a plain break); the automatic window's
  // cause is always the close that started it.
  let reason: CooldownReason | null = null;
  if (manualActive) {
    remaining = Math.ceil((manualEndMs - now) / 1000);
    mode = 'manual';
    reason = manual?.reason ?? 'manual_break';
  } else if (
    lastCloseMs &&
    session.cooldownSec > 0 &&
    cooldownGateOpen(setCount, session.cooldownMinTrades)
  ) {
    const r = Math.ceil(session.cooldownSec - (now - lastCloseMs) / 1000);
    if (r > 0) {
      remaining = r;
      mode = 'auto';
      reason = 'post_close';
    }
  }

  // Past sessions keep the old behavior: no controls, and (expired clocks aside)
  // effectively nothing to show.
  if (!isLive && !mode) return null;

  const controls = isLive && (
    <span className={styles.cooldownControls}>
      <input
        type="number"
        min="0.5"
        step="0.5"
        className={cx('input', styles.cooldownMinutes)}
        value={minutes}
        onChange={(e) => setMinutes(e.target.value)}
        aria-label={t('cockpit.cooldown.minutesLabel')}
      />
      <span className="subtle">{t('cockpit.cooldown.minutes')}</span>
      <button className="btn btn-sm" disabled={start.isPending} onClick={startFromInput}>
        {mode ? t('cockpit.cooldown.restart') : t('cockpit.cooldown.start')}
      </button>
      {mode === 'manual' && (
        <button className="btn btn-sm" disabled={stop.isPending} onClick={() => stop.mutate()}>
          {t('cockpit.cooldown.stop')}
        </button>
      )}
    </span>
  );

  if (!mode) {
    // Idle: a quiet one-line card offering the manual timer + a breather.
    return (
      <>
        <div className={cx('card', styles.cooldownIdle)} data-tour="cockpit-cooldown">
          <span className={styles.cooldownIdleLabel}>{t('cockpit.cooldown.title')}</span>
          <span className="spacer" />
          {isLive && breatheButton}
          {controls}
        </div>
        {pacerCard}
      </>
    );
  }

  const mm = Math.floor(remaining / 60);
  const ss = remaining % 60;
  const clock = `${mm}:${String(ss).padStart(2, '0')}`;

  return (
    <>
      {/* role="timer" (not a live region) so screen readers can read it on demand without
          announcing every second; the visible clock + label carry the meaning. */}
      <div className={cx('card', styles.cooldown)} data-tour="cockpit-cooldown" role="timer" aria-label={`${clock} ${t('cockpit.cooldown.remaining')}`}>
        <span className={styles.cooldownClock}>{clock}</span>
        <span>{t('cockpit.cooldown.remaining')}</span>
        {mode === 'manual' && <span className="badge">{t('cockpit.cooldown.manualBadge')}</span>}
        {/* Why the clock is running — a locked platform should never be unexplained. */}
        {reason && <span className="subtle">{t(`cockpit.cooldown.reason.${reason}`)}</span>}
        <span className="spacer" />
        {isLive && breatheButton}
        {controls}
      </div>
      {pacerCard}
    </>
  );
}

function AccountRail({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="card" data-tour="cockpit-accounts">
      <div className="card-header">
        <h2>{t('cockpit.accounts.title')}</h2>
      </div>
      <div className="card-body">
        {session.accounts.length === 0 ? (
          <p className="subtle">{t('cockpit.accounts.empty')}</p>
        ) : (
          <div className="stack">
            {session.accounts.map((a) => (
              <AccountChip key={a.accountId} account={a} currency={session.currency ?? 'USD'} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The live-session flavour of the shared account card: the same figures the Calendar day
 * view shows (realized P/L, the day's peak incl. open, stop buffer) plus the pills that
 * only mean something while the session is running.
 */
function AccountChip({ account, currency }: { account: CockpitAccountStateDto; currency: string }): JSX.Element {
  const { t } = useTranslation();

  const badges: JSX.Element[] = [];
  if (account.openPositions > 0) {
    badges.push(
      <span key="open" className="badge badge-live">
        {t('cockpit.account.open', { count: account.openPositions })}
      </span>,
    );
  }
  if (account.lockedOut) {
    badges.push(
      <span key="locked" className="badge badge-danger">
        {t('cockpit.account.locked')}
      </span>,
    );
  }
  if (account.muted) {
    badges.push(
      <span key="muted" className="badge">
        {t('cockpit.account.muted')}
      </span>,
    );
  }

  return (
    <AccountDayCard account={account} currency={currency} badges={badges.length > 0 ? badges : undefined} />
  );
}

// --- Session review (plan adherence + midday/end-of-day check-ins) ----------

function SessionReview({ session, isLive }: { session: CockpitSessionDto; isLive: boolean }): JSX.Element {
  const { t } = useTranslation();
  const middayDue =
    isLive && session.emotions.midday.length === 0 && isPastLocalTime(session.middayCheckTime, session.timeZone);
  const [open, setOpen] = useState(middayDue);

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.review.title')}</h2>
        {middayDue && <span className="badge badge-warning">{t('cockpit.review.middayDue')}</span>}
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => setOpen((o) => !o)}>
          {open ? t('cockpit.gate.collapse') : t('cockpit.review.open')}
        </button>
      </div>
      {open && (
        <div className="card-body stack">
          <Adherence session={session} />
          <div className="settings-cols">
            <EmotionPicker session={session} period="midday" title={t('cockpit.emotions.midday')} due={middayDue} />
            <EmotionPicker session={session} period="endofday" title={t('cockpit.emotions.endofday')} />
          </div>
        </div>
      )}
    </div>
  );
}

/** How the session tracked against the plan + discipline rules (computed from session data). */
function Adherence({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const closed = session.trades.filter((tr) => tr.status === 'closed');
  const reviewed = closed.filter((tr) => tr.reviewed).length;
  const longs = closed.filter((tr) => tr.direction === 'long').length;
  const shorts = closed.length - longs;
  const violations = session.trades.filter((tr) => tr.violation).length;
  const locked = session.accounts.filter((a) => a.lockedOut).length;
  const overCap = session.plan?.maxTrades != null && closed.length > session.plan.maxTrades;

  const score = session.executionScore;
  return (
    <div className="stat-grid">
      {score && (
        <Stat
          label={t('cockpit.adherence.process')}
          node={
            <span className={SCORE_TIER_CLASS[scoreTier(score.grade)]}>
              {score.score} · {score.grade}
            </span>
          }
        />
      )}
      <Stat
        label={t('cockpit.adherence.trades')}
        node={
          <span className={overCap ? 'pnl-negative' : undefined}>
            {session.plan?.maxTrades != null ? `${closed.length} / ${session.plan.maxTrades}` : closed.length}
          </span>
        }
      />
      <Stat label={t('cockpit.adherence.reviewed')} value={`${reviewed} / ${closed.length}`} />
      <Stat
        label={t('cockpit.adherence.bias')}
        value={session.plan?.bias ? t(`cockpit.plan.bias.${session.plan.bias}`, session.plan.bias) : '—'}
      />
      <Stat label={t('cockpit.adherence.direction')} value={`${longs}L / ${shorts}S`} />
      <Stat label={t('cockpit.adherence.tiltAlerts')} value={String(session.alerts.length)} />
      <Stat
        label={t('cockpit.adherence.violations')}
        node={<span className={violations > 0 ? 'pnl-negative' : undefined}>{violations}</span>}
      />
      <Stat
        label={t('cockpit.adherence.locked')}
        node={<span className={locked > 0 ? 'pnl-negative' : undefined}>{locked}</span>}
      />
    </div>
  );
}

/** The day's cumulative realized-P/L curve, above the feed (reuses the calendar block). */
function SessionPnlCurve({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const { hidePnl } = usePrivacy();
  const points = useMemo<CalendarPnlPointDto[]>(() => buildPnlCurve(session.trades), [session.trades]);

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('cockpit.pnlCurve.title')}</h2>
        <span className="subtle">{sessionDateLabel(session.tradingDate, settings.locale)}</span>
        {/* The curve itself is shape-only under hide-P/L (the axis figures are masked in
            DayPnlCurve), so it stays on screen — the caption says why the scale is blank. */}
        {hidePnl && <span className="subtle">{t('cockpit.hidePnl.curveMasked')}</span>}
      </div>
      <div className="card-body">
        {points.length > 1 ? (
          <DayPnlCurve
            points={points}
            theme={settings.theme}
            locale={settings.locale}
            timeZone={settings.displayTimezone}
          />
        ) : (
          <p className="subtle">{t('cockpit.pnlCurve.empty')}</p>
        )}
      </div>
    </div>
  );
}

/** Closed trades sorted by close time → cumulative net-P/L curve (across all accounts). */
function buildPnlCurve(trades: CockpitTradeDto[]): CalendarPnlPointDto[] {
  const closed = trades
    .filter((tr) => tr.status === 'closed' && tr.closedAtUtc)
    .sort((a, b) => new Date(a.closedAtUtc!).getTime() - new Date(b.closedAtUtc!).getTime());
  let cum = 0;
  const curve: CalendarPnlPointDto[] = [];
  for (const tr of closed) {
    cum += tr.netPnl ?? tr.grossPnl ?? 0;
    const time = Math.floor(new Date(tr.closedAtUtc!).getTime() / 1000);
    const cumulativePnl = Math.round(cum * 100) / 100;
    // Trades closing within the same second collapse into one point (last cumulative
    // value wins) — lightweight-charts requires strictly ascending times.
    const last = curve[curve.length - 1];
    if (last && last.time === time) {
      last.cumulativePnl = cumulativePnl;
    } else {
      curve.push({ time, cumulativePnl });
    }
  }
  return curve;
}

/**
 * Per-trade running realized P/L for that trade's account, as of when it closed —
 * cumulative over each account's closed trades in close-time order. Keyed by trade id.
 */
function buildRunningPnlByTrade(trades: CockpitTradeDto[]): Map<string, number> {
  const closed = trades
    .filter((tr) => tr.status === 'closed' && tr.closedAtUtc)
    .sort((a, b) => new Date(a.closedAtUtc!).getTime() - new Date(b.closedAtUtc!).getTime());
  const cumByAccount = new Map<string, number>();
  const byTrade = new Map<string, number>();
  for (const tr of closed) {
    const next = (cumByAccount.get(tr.accountId) ?? 0) + (tr.netPnl ?? tr.grossPnl ?? 0);
    cumByAccount.set(tr.accountId, next);
    byTrade.set(tr.id, Math.round(next * 100) / 100);
  }
  return byTrade;
}

// Live-feed pagination: trader-chosen page size, persisted client-side.
const FEED_PAGE_SIZE_KEY = 'tj.cockpit.feedPageSize';
const FEED_PAGE_SIZES = [5, 10, 15, 20, 25, 30, 35, 40, 45, 50];
const DEFAULT_FEED_PAGE_SIZE = 10;

function readFeedPageSize(): number {
  try {
    const v = Number(localStorage.getItem(FEED_PAGE_SIZE_KEY));
    if (FEED_PAGE_SIZES.includes(v)) return v;
  } catch {
    // private mode / storage disabled — fall back to the default.
  }
  return DEFAULT_FEED_PAGE_SIZE;
}
function writeFeedPageSize(size: number): void {
  try {
    localStorage.setItem(FEED_PAGE_SIZE_KEY, String(size));
  } catch {
    // private mode / storage disabled — the size just resets next load.
  }
}

function TradeFeed({ session }: { session: CockpitSessionDto }): JSX.Element {
  const { t } = useTranslation();
  const groups = useMemo(() => groupCockpitTrades(session.trades), [session.trades]);
  const toReview = useMemo(
    () => groups.filter((g) => g.status === 'closed' && !g.reviewed).length,
    [groups],
  );
  const runningByTrade = useMemo(() => buildRunningPnlByTrade(session.trades), [session.trades]);
  const runningByGroup = useMemo(
    () => buildRunningPnlByGroup(groups, runningByTrade),
    [groups, runningByTrade],
  );

  const [pageSize, setPageSize] = useState(readFeedPageSize);
  const [page, setPage] = useState(1);
  const total = groups.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  // Clamp in render so a shrinking feed (or a larger page size) never strands the
  // view on an empty page; user clicks always land back in range.
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * pageSize;
  const visible = groups.slice(start, start + pageSize);

  const changePageSize = (size: number): void => {
    setPageSize(size);
    writeFeedPageSize(size);
    setPage(1);
  };

  return (
    <div className="card" data-tour="cockpit-feed">
      <div className="card-header">
        <h2>{t('cockpit.feed.title')}</h2>
        {toReview > 0 && <span className="badge badge-warning">{t('cockpit.feed.toReview', { count: toReview })}</span>}
      </div>
      <div className="card-body">
        {total === 0 ? (
          <p className="subtle">{t('cockpit.feed.empty')}</p>
        ) : (
          <div className="stack">
            {visible.map((group, i) => (
              <FeedRow
                key={group.key}
                group={group}
                currency={session.currency ?? 'USD'}
                runningPnl={runningByGroup.get(group.key) ?? null}
                runningByTrade={runningByTrade}
                isTourSample={i === 0}
              />
            ))}
            <Pagination
              page={currentPage}
              pageCount={pageCount}
              pageSize={pageSize}
              total={total}
              pageSizes={FEED_PAGE_SIZES}
              onPage={setPage}
              onPageSize={changePageSize}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function FeedRow({
  group,
  currency,
  runningPnl,
  runningByTrade,
  isTourSample,
}: {
  group: CockpitTradeGroup;
  currency: string;
  runningPnl: number | null;
  runningByTrade: ReadonlyMap<string, number>;
  isTourSample?: boolean;
}): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const refresh = useRefreshSession();
  const { push } = useToast();
  const { maskAccount } = usePrivacy();
  const [expanded, setExpanded] = useState(false);

  const trade = group.primary;
  const isOpen = group.status === 'open';
  const isMixed = group.status === 'mixed';
  const isClosed = group.status === 'closed';
  const memberIds = useMemo(() => group.members.map((m) => m.id), [group.members]);
  const accountNamesTooltip = useMemo(
    () => group.members.map((m) => maskAccount(m.accountIdentifier)).join(', '),
    [group.members, maskAccount],
  );

  const review = useMutation({
    mutationFn: (reviewed: boolean) => api.setTradeReviewed(trade.id, reviewed),
    onSuccess: refresh,
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  return (
    <div
      className={cx(
        styles.row,
        group.violation && styles.rowViolation,
        (isOpen || isMixed) && !group.violation && styles.rowOpen,
        isClosed && !group.violation && !group.reviewed && styles.rowUnreviewed,
      )}
      data-tour={isTourSample ? 'cockpit-trade-row' : undefined}
    >
      {/* The header row links to the trade detail (the only way to add notes /
          screenshots, and the only path to detail for still-open positions); the
          group expand toggle and review actions sit outside the link. */}
      <div className={styles.rowHeader}>
        <Link className={cx(styles.rowMain, styles.rowMainLink)} to={`/trades/${trade.id}`}>
          <span className={styles.rowTime}>{f.time(group.displayTimeUtc)}</span>
          <span className={styles.rowSym}>{group.contractSymbol}</span>
          <DirectionBadge direction={group.direction} />
          {group.violation && (
            <span className="badge badge-danger">
              {group.isGroup && group.violationCount < group.members.length
                ? t('cockpit.feed.violationPartial', {
                    count: group.violationCount,
                    total: group.members.length,
                  })
                : t('cockpit.feed.violation')}
            </span>
          )}
          {isMixed && (
            <span
              className="badge badge-warning"
              title={t('cockpit.feed.mixedStatusHint', {
                open: group.openCount,
                total: group.members.length,
              })}
            >
              {t('cockpit.feed.mixedStatus', {
                open: group.openCount,
                total: group.members.length,
              })}
            </span>
          )}
          {!group.isGroup && <span className="subtle">{maskAccount(trade.accountIdentifier)}</span>}
          <span className="spacer" />
          {isOpen ? (
            <OpenBadge openQty={group.openQty} />
          ) : isMixed ? (
            <span className={styles.rowPnl}>
              <OpenBadge openQty={group.openQty} />
              {group.combinedPnl !== null && (
                <CockpitPnl value={group.combinedPnl} currency={currency} r={group.rMultiple} />
              )}
            </span>
          ) : (
            <span className={styles.rowPnl}>
              <CockpitPnl value={group.combinedPnl} currency={currency} r={group.rMultiple} />
              {runningPnl != null && (
                <span
                  className={styles.rowRunning}
                  title={
                    group.isGroup
                      ? t('cockpit.feed.groupRunningHint', { count: group.accountCount })
                      : t('cockpit.feed.runningHint')
                  }
                >
                  <span className={styles.rowRunningSep} aria-hidden>
                    —
                  </span>
                  <CockpitPnl value={runningPnl} currency={currency} />
                </span>
              )}
            </span>
          )}
        </Link>
        {group.isGroup && (
          <button
            type="button"
            className={cx('badge', styles.groupToggle, expanded && styles.groupToggleOpen)}
            aria-expanded={expanded}
            title={t('cockpit.feed.groupToggleHint', {
              count: group.accountCount,
              accounts: accountNamesTooltip,
            })}
            onClick={() => setExpanded((v) => !v)}
          >
            <span className={styles.groupCaret} aria-hidden>
              {expanded ? '▾' : '▸'}
            </span>
            {t('cockpit.feed.groupedAccounts', { count: group.accountCount })}
          </button>
        )}
        <div
          className={styles.rowActions}
          data-tour={isTourSample ? 'cockpit-trade-rating' : undefined}
        >
          <PlanningToggle tradeId={trade.id} planning={group.planning} onSaved={refresh} compact />
          <ConfidencePicker
            tradeId={trade.id}
            confidence={group.confidence}
            onSaved={refresh}
            compact
            pending={isOpen || isMixed}
          />
          {isClosed && (
            <button
              className={cx('btn btn-sm', styles.rowReviewBtn, group.reviewed ? '' : 'btn-primary')}
              disabled={review.isPending}
              onClick={() => review.mutate(!group.reviewed)}
            >
              {group.reviewed ? t('cockpit.feed.reviewed') : t('cockpit.feed.markReviewed')}
            </button>
          )}
        </div>
      </div>

      {/* Expandable per-account breakdown for copy-traded decisions — collapsed by
          default so the feed stays focused on decisions, one click away to spot a
          missing account, size mismatch, or copier desync. */}
      {group.isGroup && expanded && (
        <div className={styles.groupMembers}>
          {group.members.map((m) => {
            const mOpen = m.status === 'open';
            const mPnl = m.netPnl ?? m.grossPnl;
            const mRunning = runningByTrade.get(m.id) ?? null;
            return (
              <Link key={m.id} className={styles.groupMemberRow} to={`/trades/${m.id}`}>
                <span className={styles.groupMemberAccount}>{maskAccount(m.accountIdentifier)}</span>
                <span className={styles.rowTime}>
                  {f.time((mOpen ? m.openedAtUtc : m.closedAtUtc) ?? m.openedAtUtc)}
                </span>
                <span className="subtle">
                  {t('cockpit.feed.memberQty', { count: mOpen ? Math.abs(m.openQty) : m.qtyTotal })}
                </span>
                {m.violation && (
                  <span className="badge badge-danger">{t('cockpit.feed.violation')}</span>
                )}
                <span className="spacer" />
                {mOpen ? (
                  <OpenBadge openQty={m.openQty} />
                ) : (
                  <span className={styles.rowPnl}>
                    <CockpitPnl value={mPnl} currency={currency} r={m.rMultiple} />
                    {mRunning != null && (
                      <span className={styles.rowRunning} title={t('cockpit.feed.runningHint')}>
                        <span className={styles.rowRunningSep} aria-hidden>
                          —
                        </span>
                        <CockpitPnl value={mRunning} currency={currency} />
                      </span>
                    )}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      )}

      {/* Annotations row: strategy/emotion tags plus per-trade voice notes + screenshots,
          so the trader can journal without leaving the Cockpit. Open positions get the same
          surface — the strategy and the emotional read are most honest while the trade is
          still live, not reconstructed after the exit. */}
      <div
        className={styles.rowReview}
        data-tour={isTourSample ? 'cockpit-trade-annotations' : undefined}
      >
        <TradeTagsHeader
          tradeId={trade.id}
          tradeIds={group.isGroup ? memberIds : undefined}
          selected={group.tags}
          onSaved={refresh}
        />
        <TradeFeedAnnotations
          tradeId={trade.id}
          screenshots={group.screenshots}
          noteCount={group.noteCount}
          onSaved={refresh}
        />
      </div>
    </div>
  );
}
