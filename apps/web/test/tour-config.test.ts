import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AI_CONFIG,
  DEFAULT_CHART_COLORS,
  DEFAULT_CHART_INTERVAL,
  DEFAULT_COCKPIT_SETTINGS,
  DEFAULT_DISPLAY_TIMEZONE,
  DEFAULT_LOCALE,
  DEFAULT_MARKET_DATA_CONFIG,
  DEFAULT_PROVIDERS_CONFIG,
  DEFAULT_RISK_SETTINGS,
  DEFAULT_TOUR_SETTINGS,
  DEFAULT_VOICE_CONFIG,
  EMPTY_SECRET_STATE,
  TOUR_TRACK_IDS,
  type SettingsDto,
  type TourTrackId,
} from '@trading-journal/shared';
import {
  TOUR_TRACKS,
  findEligibleAutoTrack,
  getPageTrackForRoute,
  getRouteVisitKey,
  getTourSurfaceKey,
  getTourTrackById,
  resolveTrackSteps,
  type TourContextSnapshot,
} from '../src/tour/tourConfig';
import en from '../src/i18n/locales/en.json';
import es from '../src/i18n/locales/es.json';

function makeSettings(overrides: Partial<SettingsDto> = {}): SettingsDto {
  return {
    theme: 'dark',
    locale: DEFAULT_LOCALE,
    displayTimezone: DEFAULT_DISPLAY_TIMEZONE,
    chartInterval: DEFAULT_CHART_INTERVAL,
    chartColors: DEFAULT_CHART_COLORS,
    ingestConfigured: false,
    aiConfigured: false,
    voiceTranscriptionEnabled: false,
    ttsEnabled: false,
    liveIngestPaused: false,
    cockpit: DEFAULT_COCKPIT_SETTINGS,
    risk: DEFAULT_RISK_SETTINGS,
    ai: {
      ...DEFAULT_AI_CONFIG,
      anthropicApiKey: EMPTY_SECRET_STATE,
      openRouterApiKey: EMPTY_SECRET_STATE,
      openAiApiKey: EMPTY_SECRET_STATE,
    },
    voice: DEFAULT_VOICE_CONFIG,
    marketData: DEFAULT_MARKET_DATA_CONFIG,
    providers: {
      ...DEFAULT_PROVIDERS_CONFIG,
      databentoApiKey: EMPTY_SECRET_STATE,
      sierrachartDtcPassword: EMPTY_SECRET_STATE,
    },
    onboardingCompleted: true,
    needsOnboarding: false,
    tour: DEFAULT_TOUR_SETTINGS,
    ...overrides,
  };
}

function makeCtx(pathname: string, search = '', overrides: Partial<SettingsDto> = {}): TourContextSnapshot {
  return { pathname, search, settings: makeSettings(overrides) };
}

describe('tourConfig registry & i18n parity', () => {
  it('registers every TOUR_TRACK_IDS entry exactly once', () => {
    const ids = TOUR_TRACKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...TOUR_TRACK_IDS].sort());
  });

  it('has every tour step title/body key and UI tour key in both en.json and es.json', () => {
    const enMap = en as Record<string, string>;
    const esMap = es as Record<string, string>;

    for (const track of TOUR_TRACKS) {
      expect(track.steps.length).toBeGreaterThanOrEqual(2);
      expect(track.steps.length).toBeLessThanOrEqual(4);
      for (const step of track.steps) {
        expect(enMap[step.titleKey], `missing en key ${step.titleKey}`).toBeTruthy();
        expect(esMap[step.titleKey], `missing es key ${step.titleKey}`).toBeTruthy();
        expect(enMap[step.bodyKey], `missing en key ${step.bodyKey}`).toBeTruthy();
        expect(esMap[step.bodyKey], `missing es key ${step.bodyKey}`).toBeTruthy();
      }
    }

    const enTourKeys = Object.keys(enMap).filter((k) => k.startsWith('tour.') || k === 'settings.tour.reset');
    const esTourKeys = Object.keys(esMap).filter((k) => k.startsWith('tour.') || k === 'settings.tour.reset');
    expect(esTourKeys.sort()).toEqual(enTourKeys.sort());
  });
});

describe('findEligibleAutoTrack', () => {
  const alwaysPresent = () => true;

  it('always selects welcome first on any route until seen', () => {
    const emptySeen = new Set<TourTrackId>();
    expect(findEligibleAutoTrack(makeCtx('/trades'), emptySeen, alwaysPresent)?.id).toBe('welcome');
    expect(findEligibleAutoTrack(makeCtx('/cockpit'), emptySeen, alwaysPresent)?.id).toBe('welcome');
    expect(findEligibleAutoTrack(makeCtx('/assistant'), emptySeen, alwaysPresent)?.id).toBe('welcome');
    expect(findEligibleAutoTrack(makeCtx('/settings/cockpit'), emptySeen, alwaysPresent)?.id).toBe('welcome');
  });

  it('waits for waitForSelector before firing page tracks', () => {
    const seen = new Set<TourTrackId>(['welcome']);
    expect(findEligibleAutoTrack(makeCtx('/reports'), seen, () => false)).toBeNull();
    expect(
      findEligibleAutoTrack(makeCtx('/reports'), seen, (sel) => sel === '[data-tour="reports-overview"]')?.id,
    ).toBe('reports');
  });

  it('suppresses cockpit auto-start when ?date= is present, but fires on live /cockpit', () => {
    const seen = new Set<TourTrackId>(['welcome']);
    expect(findEligibleAutoTrack(makeCtx('/cockpit', '?date=2026-01-15'), seen, alwaysPresent)).toBeNull();
    expect(findEligibleAutoTrack(makeCtx('/cockpit', ''), seen, alwaysPresent)?.id).toBe('cockpit');
  });

  it('holds cockpit live-board auto-start until the first trade row appears', () => {
    const seen = new Set<TourTrackId>(['welcome', 'cockpit-preflight']);
    const emptyBoardSelectors = new Set([
      '[data-tour="cockpit-header"]',
      '[data-tour="cockpit-cooldown"]',
      '[data-tour="cockpit-accounts"]',
      '[data-tour="cockpit-feed"]',
      '[data-tour="cockpit-close-btn"]',
    ]);
    expect(findEligibleAutoTrack(makeCtx('/cockpit'), seen, (sel) => emptyBoardSelectors.has(sel))).toBeNull();

    const withFirstTrade = new Set([...emptyBoardSelectors, '[data-tour="cockpit-trade-row"]']);
    expect(findEligibleAutoTrack(makeCtx('/cockpit'), seen, (sel) => withFirstTrade.has(sel))?.id).toBe('cockpit');
  });

  it('auto-starts cockpit-preflight and cockpit-close when their wizards are open on live /cockpit', () => {
    const seenWelcome = new Set<TourTrackId>(['welcome']);
    expect(
      findEligibleAutoTrack(
        makeCtx('/cockpit'),
        seenWelcome,
        (sel) => sel === '[data-tour="cockpit-preflight"]',
      )?.id,
    ).toBe('cockpit-preflight');

    expect(
      findEligibleAutoTrack(
        makeCtx('/cockpit'),
        seenWelcome,
        (sel) => sel === '[data-tour="cockpit-close"]',
      )?.id,
    ).toBe('cockpit-close');

    // Historical /cockpit?date=... never auto-starts preflight or close tracks.
    expect(
      findEligibleAutoTrack(
        makeCtx('/cockpit', '?date=2026-01-15'),
        seenWelcome,
        (sel) => sel === '[data-tour="cockpit-close"]',
      ),
    ).toBeNull();

    // Neither wizard track triggers before welcome has been seen.
    const emptySeen = new Set<TourTrackId>();
    const preflightModalBlocksNonHost = (track: { dialogHostSelector?: string }) =>
      track.dialogHostSelector !== '[data-tour="cockpit-preflight"]';
    expect(
      findEligibleAutoTrack(
        makeCtx('/cockpit'),
        emptySeen,
        (sel) => sel === '[data-tour="cockpit-preflight"]',
        preflightModalBlocksNonHost,
      ),
    ).toBeNull();

    // An unrelated modal (e.g. OnboardingWizard) still blocks dialog-hosted tracks too.
    expect(
      findEligibleAutoTrack(
        makeCtx('/cockpit'),
        seenWelcome,
        (sel) => sel === '[data-tour="cockpit-preflight"]',
        () => true,
      ),
    ).toBeNull();
  });

  it('never auto-starts a page track on /assistant after welcome', () => {
    const seen = new Set<TourTrackId>(['welcome']);
    expect(findEligibleAutoTrack(makeCtx('/assistant'), seen, alwaysPresent)).toBeNull();
  });

  it('runs settings before settings-cockpit and requires settings to be seen first', () => {
    const seenWelcome = new Set<TourTrackId>(['welcome']);
    expect(findEligibleAutoTrack(makeCtx('/settings/cockpit'), seenWelcome, alwaysPresent)?.id).toBe('settings');

    const seenSettings = new Set<TourTrackId>(['welcome', 'settings']);
    expect(findEligibleAutoTrack(makeCtx('/settings/cockpit'), seenSettings, alwaysPresent)?.id).toBe(
      'settings-cockpit',
    );
    expect(findEligibleAutoTrack(makeCtx('/settings/accounts'), seenSettings, alwaysPresent)).toBeNull();
  });
});

describe('getPageTrackForRoute (manual replay)', () => {
  it('picks the most specific page track and excludes welcome & /assistant', () => {
    expect(getPageTrackForRoute('/assistant', '')).toBeNull();
    expect(getPageTrackForRoute('/trades', '')?.id).toBe('trades');
    expect(getPageTrackForRoute('/trades/trade-123', '')?.id).toBe('trade-detail');
    expect(getPageTrackForRoute('/cockpit', '?date=2026-01-15')?.id).toBe('cockpit');
    expect(getPageTrackForRoute('/calendar', '')?.id).toBe('calendar');
    expect(getPageTrackForRoute('/calendar/2026-01-15', '')?.id).toBe('calendar-day');
    expect(getPageTrackForRoute('/reports', '')?.id).toBe('reports');
    expect(getPageTrackForRoute('/review/weekly', '')?.id).toBe('review-weekly');
    expect(getPageTrackForRoute('/review/leaks', '')?.id).toBe('review-leaks');
    expect(getPageTrackForRoute('/settings/preferences', '')?.id).toBe('settings');
    expect(getPageTrackForRoute('/settings/cockpit', '')?.id).toBe('settings-cockpit');
  });
});

describe('resolveTrackSteps', () => {
  it('includes optional empty-state step on /trades only when target is visible', () => {
    const track = getTourTrackById('trades')!;
    const withTrades = resolveTrackSteps(track, makeCtx('/trades'), (sel) => sel !== '[data-tour="trades-empty"]');
    expect(withTrades.map((s) => s.id)).toEqual(['decisions', 'filters']);

    const emptyTrades = resolveTrackSteps(track, makeCtx('/trades'), () => true);
    expect(emptyTrades.map((s) => s.id)).toEqual(['decisions', 'filters', 'empty']);
  });

  it('includes reports AI step only when settings.aiConfigured is true', () => {
    const track = getTourTrackById('reports')!;
    const noAi = resolveTrackSteps(track, makeCtx('/reports', '', { aiConfigured: false }), () => true);
    expect(noAi.map((s) => s.id)).toEqual(['slices', 'diagnostics']);

    const withAi = resolveTrackSteps(track, makeCtx('/reports', '', { aiConfigured: true }), () => true);
    expect(withAi.map((s) => s.id)).toEqual(['slices', 'diagnostics', 'ai']);
  });
  it('resolves all cockpit board steps with safe fallbacks for manual replay when 0 trades exist', () => {
    const track = getTourTrackById('cockpit')!;
    const steps = resolveTrackSteps(track, makeCtx('/cockpit'), (sel) => sel === '[data-tour="cockpit-feed"]');
    expect(steps.map((s) => s.id)).toEqual(['tradeRating', 'tradeAnnotations', 'cooldown', 'closeSession']);
    expect(steps[0]?.fallbackTarget).toBe('[data-tour="cockpit-feed"]');
    expect(steps[1]?.fallbackTarget).toBe('[data-tour="cockpit-feed"]');
    expect(steps[2]?.fallbackTarget).toBe('[data-tour="cockpit-accounts"]');
    expect(steps[3]?.fallbackTarget).toBe('[data-tour="cockpit-header"]');
  });
});

describe('getRouteVisitKey & getTourSurfaceKey', () => {
  it('treats historical /cockpit?date=... as a distinct visit from live /cockpit while ignoring ordinary filters', () => {
    expect(getRouteVisitKey('/cockpit', '')).toBe('/cockpit');
    expect(getRouteVisitKey('/cockpit', '?date=2026-01-15')).toBe('/cockpit?date=2026-01-15');
    expect(getRouteVisitKey('/cockpit', '?date=2026-01-15')).not.toBe(getRouteVisitKey('/cockpit', ''));
    expect(getRouteVisitKey('/trades', '?accountId=abc&grouped=1')).toBe('/trades');
    expect(getRouteVisitKey('/reports', '?range=30d')).toBe('/reports');
  });

  it('distinguishes Cockpit preflight, empty board, active-trade board, and close-session surfaces within a single /cockpit visit', () => {
    const preflightKey = getTourSurfaceKey('/cockpit', '', (sel) => sel === '[data-tour="cockpit-preflight"]');
    const emptyBoardKey = getTourSurfaceKey('/cockpit', '', () => false);
    const activeTradesKey = getTourSurfaceKey('/cockpit', '', (sel) => sel === '[data-tour="cockpit-trade-row"]');
    const closeKey = getTourSurfaceKey('/cockpit', '', (sel) => sel === '[data-tour="cockpit-close"]');

    expect(preflightKey).toBe('/cockpit#cockpit-preflight');
    expect(emptyBoardKey).toBe('/cockpit');
    expect(activeTradesKey).toBe('/cockpit#trades');
    expect(closeKey).toBe('/cockpit#cockpit-close');
    expect(new Set([preflightKey, emptyBoardKey, activeTradesKey, closeKey]).size).toBe(4);

    // Historical /cockpit?date=... never transitions into a live #trades surface.
    expect(
      getTourSurfaceKey('/cockpit', '?date=2026-01-15', (sel) => sel === '[data-tour="cockpit-trade-row"]'),
    ).toBe('/cockpit?date=2026-01-15');

    // Non-dialog routes remain keyed purely by route visit.
    expect(getTourSurfaceKey('/trades', '?grouped=1', () => false)).toBe('/trades');
  });

  it('allows welcome on 0-trade /cockpit followed by cockpit on trade #1, while preventing back-to-back ambush when trades already exist', () => {
    const ctx = makeCtx('/cockpit');
    const seen = new Set<TourTrackId>();
    const noModal = () => false;

    // Case A: User lands on 0-trade /cockpit before seeing welcome.
    const emptyDom = (sel: string) => sel === '[data-tour="cockpit-feed"]';
    const welcomeTrack = findEligibleAutoTrack(ctx, seen, emptyDom, noModal);
    expect(welcomeTrack?.id).toBe('welcome');
    const dismissedEmptySurface = getTourSurfaceKey(ctx.pathname, ctx.search, emptyDom);
    seen.add('welcome');

    // Still 0 trades: nothing eligible.
    expect(findEligibleAutoTrack(ctx, seen, emptyDom, noModal)).toBeNull();

    // Trade #1 arrives in the same /cockpit visit: surface transitions from '/cockpit' to '/cockpit#trades'.
    const withTradeDom = (sel: string) =>
      sel === '[data-tour="cockpit-feed"]' || sel === '[data-tour="cockpit-trade-row"]';
    const tradeSurface = getTourSurfaceKey(ctx.pathname, ctx.search, withTradeDom);
    expect(tradeSurface).not.toBe(dismissedEmptySurface);
    expect(findEligibleAutoTrack(ctx, seen, withTradeDom, noModal)?.id).toBe('cockpit');

    // Case B: User lands on /cockpit with trades already present before seeing welcome.
    const freshSeen = new Set<TourTrackId>();
    expect(findEligibleAutoTrack(ctx, freshSeen, withTradeDom, noModal)?.id).toBe('welcome');
    const dismissedTradeSurface = getTourSurfaceKey(ctx.pathname, ctx.search, withTradeDom);
    freshSeen.add('welcome');
    // Surface did not change after dismissing welcome -> TourContext suppresses immediate back-to-back ambush.
    expect(getTourSurfaceKey(ctx.pathname, ctx.search, withTradeDom)).toBe(dismissedTradeSurface);
  });

  it('guides all three live Cockpit phases (pre-flight -> first trade -> close session) in one continuous visit', () => {
    const ctx = makeCtx('/cockpit');
    const seen = new Set<TourTrackId>(['welcome']);
    let lastDismissed: string | null = null;

    const step = (present: ReadonlySet<string>, activeModalSelector?: string) => {
      const isPresent = (sel: string) => present.has(sel);
      const surface = getTourSurfaceKey(ctx.pathname, ctx.search, isPresent);
      if (lastDismissed === surface) return null;
      const track = findEligibleAutoTrack(
        ctx,
        seen,
        isPresent,
        (candidate) => Boolean(activeModalSelector && candidate.dialogHostSelector !== activeModalSelector),
      );
      if (track) {
        lastDismissed = track.dialogHostSelector ? `/cockpit#${track.id}` : surface;
        seen.add(track.id);
      }
      return track?.id ?? null;
    };

    // 1. Pre-flight opens
    expect(step(new Set(['[data-tour="cockpit-preflight"]']), '[data-tour="cockpit-preflight"]')).toBe(
      'cockpit-preflight',
    );
    // Re-evaluating while preflight still open does not re-fire
    expect(step(new Set(['[data-tour="cockpit-preflight"]']), '[data-tour="cockpit-preflight"]')).toBeNull();

    // 2. Pre-flight finishes -> empty board stays quiet until first trade
    expect(step(new Set(['[data-tour="cockpit-feed"]', '[data-tour="cockpit-header"]']))).toBeNull();

    // 3. First trade arrives -> live board tour fires
    expect(
      step(new Set(['[data-tour="cockpit-feed"]', '[data-tour="cockpit-trade-row"]'])),
    ).toBe('cockpit');

    // 4. Close session wizard opens -> close tour fires
    expect(step(new Set(['[data-tour="cockpit-close"]']), '[data-tour="cockpit-close"]')).toBe('cockpit-close');
  });
});

describe('DOM anchor registry audit', () => {
  function collectTsxFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) out.push(...collectTsxFiles(full));
      else if (entry.endsWith('.tsx')) out.push(full);
    }
    return out;
  }

  it('references only [data-tour="..."] anchors that exist in apps/web/src', () => {
    const srcDir = fileURLToPath(new URL('../src', import.meta.url));
    const corpus = collectTsxFiles(srcDir)
      .map((f) => readFileSync(f, 'utf8'))
      .join('\n');

    const selectors = new Set<string>();
    for (const track of TOUR_TRACKS) {
      if (track.waitForSelector) selectors.add(track.waitForSelector);
      if (track.dialogHostSelector) selectors.add(track.dialogHostSelector);
      for (const step of track.steps) {
        if (step.target) selectors.add(step.target);
        if (step.fallbackTarget) selectors.add(step.fallbackTarget);
      }
    }

    for (const sel of selectors) {
      const match = sel.match(/^\[data-tour="([^"]+)"\]$/);
      expect(match, `unexpected selector syntax: ${sel}`).toBeTruthy();
      const attr = match![1]!;
      const present =
        corpus.includes(`data-tour="${attr}"`) ||
        corpus.includes(`'${attr}'`) ||
        (attr.startsWith('settings-tab-') && corpus.includes('data-tour={`settings-tab-${slug}`}'));
      expect(present, `missing DOM anchor for ${sel}`).toBe(true);
    }
  });
});
