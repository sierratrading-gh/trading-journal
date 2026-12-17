import type { Placement } from '@floating-ui/react';
import type { SettingsDto, TourTrackId } from '@trading-journal/shared';

export interface TourContextSnapshot {
  pathname: string;
  search: string;
  settings: SettingsDto;
}

export interface TourStepDef {
  id: string;
  titleKey: string;
  bodyKey: string;
  /** Primary CSS selector to spotlight. Omit for a centered card. */
  target?: string;
  /** Fallback CSS selector if primary target is absent or hidden (0x0). */
  fallbackTarget?: string;
  /** Preferred Floating UI placement relative to the spotlight target. */
  placement?: Placement;
  /** If true and neither target nor fallbackTarget is visible in DOM, skip this step. */
  optional?: boolean;
  /** Optional predicate evaluated when resolving steps for a track. */
  when?: (ctx: TourContextSnapshot) => boolean;
  /** Render the direct "Skip all tours" action alongside Next/Skip. */
  showDisableAll?: boolean;
}

export interface TourTrackDef {
  id: TourTrackId;
  /** Global tracks (Welcome) are excluded from "Replay tour for this page". */
  isGlobal?: boolean;
  /** Route matcher used for both auto-start and manual page replay. */
  matchesRoute: (pathname: string, search: string) => boolean;
  /** Extra gate for automatic triggering only (manual replay bypasses this). */
  autoMatch?: (ctx: TourContextSnapshot) => boolean;
  /** Tracks that must already be marked seen before this track can auto-start. */
  requiresSeen?: readonly TourTrackId[];
  /** Selector that must exist in DOM before auto-start fires (avoids loading/empty states). */
  waitForSelector?: string;
  /**
   * Selector of a modal dialog (`role="dialog" aria-modal="true"`) that THIS track is
   * designed to run over (e.g. Cockpit Pre-Flight or Close Session). When set, that
   * specific dialog is exempt from blocking auto-start while unrelated modals still block.
   */
  dialogHostSelector?: string;
  /** Higher number wins when picking "Replay tour for this page" on overlapping routes. */
  replayPriority?: number;
  steps: readonly TourStepDef[];
}

const isTradeDetailPath = (p: string): boolean => /^\/trades\/[^/]+$/.test(p);
const isCalendarDayPath = (p: string): boolean => /^\/calendar\/\d{4}-\d{2}-\d{2}$/.test(p);

/**
 * Declarative registry of all product-tour tracks.
 *
 * Order matters for auto-start priority:
 * 1. `welcome` always runs first on any route.
 * 2. `settings` (Configuration Map) precedes `settings-cockpit`, which also requires `settings`.
 */
export const TOUR_TRACKS: readonly TourTrackDef[] = [
  {
    id: 'welcome',
    isGlobal: true,
    matchesRoute: () => true,
    steps: [
      {
        id: 'workflow',
        titleKey: 'tour.welcome.workflow.title',
        bodyKey: 'tour.welcome.workflow.body',
        target: '[data-tour="app-nav"]',
        fallbackTarget: '[data-tour="nav-toggle"]',
        placement: 'bottom',
        showDisableAll: true,
      },
      {
        id: 'privacy',
        titleKey: 'tour.welcome.privacy.title',
        bodyKey: 'tour.welcome.privacy.body',
        target: '[data-tour="privacy-menu"]',
        placement: 'bottom-end',
      },
      {
        id: 'settings',
        titleKey: 'tour.welcome.settings.title',
        bodyKey: 'tour.welcome.settings.body',
        target: '[data-tour="nav-settings"]',
        fallbackTarget: '[data-tour="nav-toggle"]',
        placement: 'bottom',
      },
      {
        id: 'help',
        titleKey: 'tour.welcome.help.title',
        bodyKey: 'tour.welcome.help.body',
        target: '[data-tour="tour-menu"]',
        placement: 'bottom-end',
      },
    ],
  },
  {
    id: 'trades',
    matchesRoute: (p) => p === '/trades',
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="trades-content"]',
    replayPriority: 10,
    steps: [
      {
        id: 'decisions',
        titleKey: 'tour.trades.decisions.title',
        bodyKey: 'tour.trades.decisions.body',
        target: '[data-tour="trades-view-toggle"]',
        fallbackTarget: '[data-tour="trades-toolbar"]',
        placement: 'bottom',
      },
      {
        id: 'filters',
        titleKey: 'tour.trades.filters.title',
        bodyKey: 'tour.trades.filters.body',
        target: '[data-tour="trades-toolbar"]',
        placement: 'bottom',
      },
      {
        id: 'empty',
        titleKey: 'tour.trades.empty.title',
        bodyKey: 'tour.trades.empty.body',
        target: '[data-tour="trades-empty"]',
        placement: 'top',
        optional: true,
      },
    ],
  },
  {
    id: 'trade-detail',
    matchesRoute: (p) => isTradeDetailPath(p),
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="trade-annotations"]',
    replayPriority: 10,
    steps: [
      {
        id: 'annotations',
        titleKey: 'tour.tradeDetail.annotations.title',
        bodyKey: 'tour.tradeDetail.annotations.body',
        target: '[data-tour="trade-annotations"]',
        placement: 'bottom',
      },
      {
        id: 'risk',
        titleKey: 'tour.tradeDetail.risk.title',
        bodyKey: 'tour.tradeDetail.risk.body',
        target: '[data-tour="trade-risk"]',
        placement: 'top',
      },
      {
        id: 'playbook',
        titleKey: 'tour.tradeDetail.playbook.title',
        bodyKey: 'tour.tradeDetail.playbook.body',
        target: '[data-tour="trade-playbook"]',
        placement: 'top',
      },
      {
        id: 'side',
        titleKey: 'tour.tradeDetail.side.title',
        bodyKey: 'tour.tradeDetail.side.body',
        target: '[data-tour="trade-side"]',
        placement: 'left',
      },
    ],
  },
  {
    id: 'cockpit',
    matchesRoute: (p) => p === '/cockpit',
    autoMatch: ({ search }) => !new URLSearchParams(search).get('date'),
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="cockpit-trade-row"]',
    replayPriority: 10,
    steps: [
      {
        id: 'tradeRating',
        titleKey: 'tour.cockpit.tradeRating.title',
        bodyKey: 'tour.cockpit.tradeRating.body',
        target: '[data-tour="cockpit-trade-rating"]',
        fallbackTarget: '[data-tour="cockpit-feed"]',
        placement: 'bottom',
      },
      {
        id: 'tradeAnnotations',
        titleKey: 'tour.cockpit.tradeAnnotations.title',
        bodyKey: 'tour.cockpit.tradeAnnotations.body',
        target: '[data-tour="cockpit-trade-annotations"]',
        fallbackTarget: '[data-tour="cockpit-feed"]',
        placement: 'bottom',
      },
      {
        id: 'cooldown',
        titleKey: 'tour.cockpit.cooldown.title',
        bodyKey: 'tour.cockpit.cooldown.body',
        target: '[data-tour="cockpit-cooldown"]',
        fallbackTarget: '[data-tour="cockpit-accounts"]',
        placement: 'bottom',
      },
      {
        id: 'closeSession',
        titleKey: 'tour.cockpit.closeSession.title',
        bodyKey: 'tour.cockpit.closeSession.body',
        target: '[data-tour="cockpit-close-btn"]',
        fallbackTarget: '[data-tour="cockpit-header"]',
        placement: 'bottom-end',
      },
    ],
  },
  {
    id: 'cockpit-preflight',
    matchesRoute: (p) => p === '/cockpit',
    autoMatch: ({ search }) => !new URLSearchParams(search).get('date'),
    requiresSeen: ['welcome'],
    dialogHostSelector: '[data-tour="cockpit-preflight"]',
    waitForSelector: '[data-tour="cockpit-preflight"]',
    replayPriority: 5,
    steps: [
      {
        id: 'steps',
        titleKey: 'tour.cockpitPreflight.steps.title',
        bodyKey: 'tour.cockpitPreflight.steps.body',
        target: '[data-tour="cockpit-preflight-bar"]',
        placement: 'bottom',
      },
      {
        id: 'focus',
        titleKey: 'tour.cockpitPreflight.focus.title',
        bodyKey: 'tour.cockpitPreflight.focus.body',
        target: '[data-tour="cockpit-preflight-step"]',
        placement: 'bottom',
      },
      {
        id: 'controls',
        titleKey: 'tour.cockpitPreflight.controls.title',
        bodyKey: 'tour.cockpitPreflight.controls.body',
        target: '[data-tour="cockpit-preflight-footer"]',
        placement: 'top',
      },
    ],
  },
  {
    id: 'cockpit-close',
    matchesRoute: (p) => p === '/cockpit',
    autoMatch: ({ search }) => !new URLSearchParams(search).get('date'),
    requiresSeen: ['welcome'],
    dialogHostSelector: '[data-tour="cockpit-close"]',
    waitForSelector: '[data-tour="cockpit-close"]',
    replayPriority: 5,
    steps: [
      {
        id: 'ritual',
        titleKey: 'tour.cockpitClose.ritual.title',
        bodyKey: 'tour.cockpitClose.ritual.body',
        target: '[data-tour="cockpit-close-bar"]',
        placement: 'bottom',
      },
      {
        id: 'loop',
        titleKey: 'tour.cockpitClose.loop.title',
        bodyKey: 'tour.cockpitClose.loop.body',
        target: '[data-tour="cockpit-close-step"]',
        placement: 'bottom',
      },
      {
        id: 'save',
        titleKey: 'tour.cockpitClose.save.title',
        bodyKey: 'tour.cockpitClose.save.body',
        target: '[data-tour="cockpit-close-footer"]',
        placement: 'top',
      },
    ],
  },
  {
    id: 'calendar',
    matchesRoute: (p) => p === '/calendar',
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="calendar-grid"]',
    replayPriority: 10,
    steps: [
      {
        id: 'clickable',
        titleKey: 'tour.calendar.clickable.title',
        bodyKey: 'tour.calendar.clickable.body',
        target: '[data-tour="calendar-day-sample"]',
        fallbackTarget: '[data-tour="calendar-grid"]',
        placement: 'bottom',
      },
      {
        id: 'weekly',
        titleKey: 'tour.calendar.weekly.title',
        bodyKey: 'tour.calendar.weekly.body',
        target: '[data-tour="calendar-week-rollup"]',
        fallbackTarget: '[data-tour="calendar-grid"]',
        placement: 'left',
      },
    ],
  },
  {
    id: 'calendar-day',
    matchesRoute: (p) => isCalendarDayPath(p),
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="day-journal"]',
    replayPriority: 10,
    steps: [
      {
        id: 'journal',
        titleKey: 'tour.calendarDay.journal.title',
        bodyKey: 'tour.calendarDay.journal.body',
        target: '[data-tour="day-journal"]',
        placement: 'left',
      },
      {
        id: 'stepping',
        titleKey: 'tour.calendarDay.stepping.title',
        bodyKey: 'tour.calendarDay.stepping.body',
        target: '[data-tour="day-nav"]',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'reports',
    matchesRoute: (p) => p === '/reports',
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="reports-overview"]',
    replayPriority: 10,
    steps: [
      {
        id: 'slices',
        titleKey: 'tour.reports.slices.title',
        bodyKey: 'tour.reports.slices.body',
        target: '[data-tour="reports-toolbar"]',
        placement: 'bottom',
      },
      {
        id: 'diagnostics',
        titleKey: 'tour.reports.diagnostics.title',
        bodyKey: 'tour.reports.diagnostics.body',
        target: '[data-tour="reports-overview"]',
        placement: 'bottom',
      },
      {
        id: 'ai',
        titleKey: 'tour.reports.ai.title',
        bodyKey: 'tour.reports.ai.body',
        target: '[data-tour="reports-ai"]',
        placement: 'left',
        optional: true,
        when: ({ settings }) => settings.aiConfigured,
      },
    ],
  },
  {
    id: 'review-weekly',
    matchesRoute: (p) => p === '/review/weekly',
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="weekly-head"]',
    replayPriority: 10,
    steps: [
      {
        id: 'process',
        titleKey: 'tour.reviewWeekly.process.title',
        bodyKey: 'tour.reviewWeekly.process.body',
        target: '[data-tour="weekly-metrics"]',
        fallbackTarget: '[data-tour="weekly-head"]',
        placement: 'bottom',
      },
      {
        id: 'focus',
        titleKey: 'tour.reviewWeekly.focus.title',
        bodyKey: 'tour.reviewWeekly.focus.body',
        target: '[data-tour="weekly-editor"]',
        fallbackTarget: '[data-tour="weekly-head"]',
        placement: 'top',
      },
    ],
  },
  {
    id: 'review-leaks',
    matchesRoute: (p) => p === '/review/leaks',
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="leaks-head"]',
    replayPriority: 10,
    steps: [
      {
        id: 'suggestions',
        titleKey: 'tour.reviewLeaks.suggestions.title',
        bodyKey: 'tour.reviewLeaks.suggestions.body',
        target: '[data-tour="leaks-suggestions"]',
        fallbackTarget: '[data-tour="leaks-head"]',
        placement: 'bottom',
      },
      {
        id: 'lifecycle',
        titleKey: 'tour.reviewLeaks.lifecycle.title',
        bodyKey: 'tour.reviewLeaks.lifecycle.body',
        target: '[data-tour="leaks-add"]',
        fallbackTarget: '[data-tour="leaks-head"]',
        placement: 'bottom',
      },
    ],
  },
  {
    id: 'settings',
    matchesRoute: (p) => p === '/settings' || p.startsWith('/settings/'),
    requiresSeen: ['welcome'],
    waitForSelector: '[data-tour="settings-nav"]',
    replayPriority: 10,
    steps: [
      {
        id: 'prefsData',
        titleKey: 'tour.settings.prefsData.title',
        bodyKey: 'tour.settings.prefsData.body',
        target: '[data-tour="settings-tab-preferences"]',
        fallbackTarget: '[data-tour="settings-nav"]',
        placement: 'right',
      },
      {
        id: 'accountsInstruments',
        titleKey: 'tour.settings.accountsInstruments.title',
        bodyKey: 'tour.settings.accountsInstruments.body',
        target: '[data-tour="settings-tab-accounts"]',
        fallbackTarget: '[data-tour="settings-nav"]',
        placement: 'right',
      },
      {
        id: 'journaling',
        titleKey: 'tour.settings.journaling.title',
        bodyKey: 'tour.settings.journaling.body',
        target: '[data-tour="settings-tab-journaling"]',
        fallbackTarget: '[data-tour="settings-nav"]',
        placement: 'right',
      },
      {
        id: 'cockpitMore',
        titleKey: 'tour.settings.cockpitMore.title',
        bodyKey: 'tour.settings.cockpitMore.body',
        target: '[data-tour="settings-tab-cockpit"]',
        fallbackTarget: '[data-tour="settings-nav"]',
        placement: 'right',
      },
    ],
  },
  {
    id: 'settings-cockpit',
    matchesRoute: (p) => p === '/settings/cockpit',
    requiresSeen: ['welcome', 'settings'],
    waitForSelector: '[data-tour="settings-cockpit-session"]',
    replayPriority: 20,
    steps: [
      {
        id: 'session',
        titleKey: 'tour.settingsCockpit.session.title',
        bodyKey: 'tour.settingsCockpit.session.body',
        target: '[data-tour="settings-cockpit-session"]',
        placement: 'bottom',
      },
      {
        id: 'tilt',
        titleKey: 'tour.settingsCockpit.tilt.title',
        bodyKey: 'tour.settingsCockpit.tilt.body',
        target: '[data-tour="settings-cockpit-tilt"]',
        placement: 'top',
      },
      {
        id: 'ifthen',
        titleKey: 'tour.settingsCockpit.ifthen.title',
        bodyKey: 'tour.settingsCockpit.ifthen.body',
        target: '[data-tour="settings-cockpit-ifthen"]',
        placement: 'top',
      },
    ],
  },
];

export function getTourTrackById(id: TourTrackId): TourTrackDef | undefined {
  return TOUR_TRACKS.find((t) => t.id === id);
}

/**
 * Normalized route-visit identity for "max one auto-tour per route visit" suppression
 * and closing active tours on navigation. Ordinary filter params on `/trades` or
 * `/reports` stay within the same visit, while `/cockpit?date=...` (historical review)
 * is distinct from live `/cockpit`.
 */
export function getRouteVisitKey(pathname: string, search: string): string {
  if (pathname === '/cockpit') {
    const date = new URLSearchParams(search).get('date');
    if (date) return `/cockpit?date=${date}`;
  }
  return pathname;
}

/**
 * Normalized surface key combining route visit with any active dialog-hosted tour surface
 * (e.g. Cockpit Pre-Flight or Close Session) and the Cockpit first-trade boundary.
 * Preserves "max one auto-tour per surface visit" on every route (dismissing `welcome` on
 * `/trades` still suppresses `trades` until navigation, and dismissing `welcome` on live
 * `/cockpit` when trades already exist suppresses `cockpit` until navigation), while letting
 * distinct Cockpit session phases (Pre-Flight → empty board → Live Board after first trade
 * → Close Session) each guide the user once within the same session visit.
 */
export function getTourSurfaceKey(
  pathname: string,
  search: string,
  isSelectorPresent: (selector: string) => boolean,
): string {
  const visitKey = getRouteVisitKey(pathname, search);
  for (const track of TOUR_TRACKS) {
    if (track.dialogHostSelector && isSelectorPresent(track.dialogHostSelector)) {
      return `${visitKey}#${track.id}`;
    }
  }
  if (visitKey === '/cockpit' && isSelectorPresent('[data-tour="cockpit-trade-row"]')) {
    return `${visitKey}#trades`;
  }
  return visitKey;
}

/**
 * Most-specific non-global track matching the current route (for `? → Replay tour for this page`).
 * Returns `null` on routes intentionally excluded from page tours (e.g. `/assistant`).
 */
export function getPageTrackForRoute(pathname: string, search: string): TourTrackDef | null {
  let best: TourTrackDef | null = null;
  for (const track of TOUR_TRACKS) {
    if (track.isGlobal) continue;
    if (!track.matchesRoute(pathname, search)) continue;
    if (!best || (track.replayPriority ?? 0) > (best.replayPriority ?? 0)) {
      best = track;
    }
  }
  return best;
}

/**
 * Pick the next track eligible to auto-start on the current route, or `null` if none qualify.
 */
export function findEligibleAutoTrack(
  ctx: TourContextSnapshot,
  seenTracks: ReadonlySet<TourTrackId>,
  isSelectorPresent: (selector: string) => boolean,
  isTrackBlocked?: (track: TourTrackDef) => boolean,
): TourTrackDef | null {
  for (const track of TOUR_TRACKS) {
    if (seenTracks.has(track.id)) continue;
    if (!track.matchesRoute(ctx.pathname, ctx.search)) continue;
    if (track.autoMatch && !track.autoMatch(ctx)) continue;
    if (track.requiresSeen && !track.requiresSeen.every((req) => seenTracks.has(req))) continue;
    if (track.waitForSelector && !isSelectorPresent(track.waitForSelector)) continue;
    if (isTrackBlocked?.(track)) continue;
    return track;
  }
  return null;
}

/**
 * Filter a track's steps down to those applicable right now (predicate + optional target visibility).
 */
export function resolveTrackSteps(
  track: TourTrackDef,
  ctx: TourContextSnapshot,
  isTargetVisible: (selector: string) => boolean,
): TourStepDef[] {
  const out: TourStepDef[] = [];
  for (const step of track.steps) {
    if (step.when && !step.when(ctx)) continue;
    if (step.optional) {
      const hasPrimary = step.target ? isTargetVisible(step.target) : false;
      const hasFallback = step.fallbackTarget ? isTargetVisible(step.fallbackTarget) : false;
      if (!hasPrimary && !hasFallback) continue;
    }
    out.push(step);
  }
  return out;
}
