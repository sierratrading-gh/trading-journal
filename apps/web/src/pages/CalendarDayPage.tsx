import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  aggregateBars,
  effectiveChartIntervalSeconds,
  shiftMonth,
  type CalendarDayStatsDto,
  type TradesQuery,
} from '@trading-journal/shared';
import { calendarDayQuery, useCalendarDay, useCalendarMonth, useTrades } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { DayExecutionsChart } from '../components/DayExecutionsChart';
import { ChartReplayControls } from '../components/ChartReplayControls';
import { computeReplayBounds, type ReplaySpeed } from '../components/chartReplay';
import { BrandStamp } from '../components/BrandMark';
import { DayReadinessCard } from '../components/DayReadinessCard';
import { DayEmotionsCard } from '../components/DayEmotionsCard';
import { DayNotesCard } from '../components/DayNotesCard';
import { MissedTradesCard } from '../components/MissedTradesCard';
import { DailyIntention } from '../components/DailyIntention';
import { AiInsightsPanel } from '../components/AiInsightsPanel';
import { IntervalSelector } from '../components/IntervalSelector';
import { DayPnlCurve } from '../components/DayPnlCurve';
import { AccountDayGrid } from '../components/AccountDayCard';
import { TradesTable } from '../components/TradesTable';
import { Stat } from '../components/Stat';
import { CockpitPnl, Dash, MaskedPnl, Pnl, rTotalTitle } from '../components/values';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { queryToSearchParams, searchParamsToQuery, type SortKey } from './tradesQuery';
import styles from './calendar.module.css';

export function CalendarDayPage(): JSX.Element {
  const { date = '' } = useParams();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { settings, update } = useSettings();
  const f = useFormat();
  const [searchParams] = useSearchParams();

  const search = searchParams.toString();
  // Stable identity across renders — it feeds query keys and a prefetch effect's deps.
  const accountIds = useMemo(
    () => (searchParams.get('accounts') ?? '').split(',').map((s) => s.trim()).filter(Boolean).sort(),
    [searchParams],
  );
  const month = searchParams.get('month') || date.slice(0, 7);
  const backSearch = (() => {
    const p = new URLSearchParams({ month });
    if (accountIds.length) p.set('accounts', accountIds.join(','));
    return p.toString();
  })();

  const day = useCalendarDay(date, accountIds);

  // Walk prev/next among the days that actually have trades, same pattern as the trade
  // detail page's ← / → navigation. A month grid only spans whole weeks, so its first/last
  // trading days are a Monday and a Friday — walking one grid alone dead-ends there. Span
  // the adjacent months too so the edges resolve; the current month is already cached from
  // the grid the user clicked through, and the neighbours are one small fetch each.
  const weekStart: 0 | 1 = settings.locale === 'es' ? 1 : 0;
  const prevMonth = useCalendarMonth(shiftMonth(month, -1), accountIds, weekStart);
  const thisMonth = useCalendarMonth(month, accountIds, weekStart);
  const nextMonth = useCalendarMonth(shiftMonth(month, 1), accountIds, weekStart);
  // Grids overlap at the seams (each pads to whole weeks), so dedupe before sorting.
  const dayDates = [
    ...new Set([prevMonth, thisMonth, nextMonth].flatMap((q) => (q.data?.days ?? []).map((d) => d.date))),
  ].sort();
  // Bracket by date rather than by index, so the buttons still work on a day that has no
  // trades of its own (journalled pre-market days aren't in `days` and have no index).
  const prevDate = dayDates.filter((d) => d < date).pop();
  const nextDate = dayDates.find((d) => d > date);
  // Re-anchor `month` on the target's own month: it drives the back link and re-centres
  // the three-month window, so a run of next-clicks keeps finding further days.
  const goTo = (targetDate: string) => {
    const p = new URLSearchParams(search);
    p.set('month', targetDate.slice(0, 7));
    navigate({ pathname: `/calendar/${targetDate}`, search: p.toString() });
  };

  // Warm the cache for the neighbours so clicking prev/next renders instantly.
  useEffect(() => {
    for (const neighborDate of [prevDate, nextDate]) {
      if (neighborDate) void queryClient.prefetchQuery({ ...calendarDayQuery(neighborDate, accountIds), staleTime: 60_000 });
    }
  }, [prevDate, nextDate, accountIds, queryClient]);

  // ← / → walk the trading days, unless the user is typing in a form control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.('input, select, textarea, [contenteditable="true"]')) return;
      if (e.key === 'ArrowLeft' && prevDate) {
        e.preventDefault();
        goTo(prevDate);
      } else if (e.key === 'ArrowRight' && nextDate) {
        e.preventDefault();
        goTo(nextDate);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prevDate, nextDate, search, navigate]);

  const [sortBy, setSortBy] = useState<SortKey>('openedAtUtc');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [contractIdx, setContractIdx] = useState(0);
  const [replayOpen, setReplayOpen] = useState(false);
  const [replayPlaying, setReplayPlaying] = useState(false);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>(4);
  const [replayCursor, setReplayCursor] = useState(0);

  // Close session replay when navigating to another date or switching contracts.
  useEffect(() => {
    setReplayOpen(false);
    setReplayPlaying(false);
    setReplayCursor(0);
  }, [date, contractIdx, settings.chartInterval]);

  // Build the day's trades query by round-tripping through the URL serializer, so it
  // is byte-identical to what the detail page reconstructs → same React Query cache
  // entry → prev/next walks exactly this day's trades across all selected accounts.
  const base: TradesQuery | null = day.data
    ? {
        // Empty here means "all accounts" (the day view's default) — keep it `undefined`
        // so it serializes to no `accounts` param, not the explicit "none" sentinel.
        accountIds: accountIds.length ? accountIds : undefined,
        dateField: 'closed',
        from: day.data.fromUtc,
        to: day.data.toUtc,
        sortBy,
        sortDir,
      }
    : null;
  const navParams = base ? queryToSearchParams(base) : null;
  const tableQuery: TradesQuery = navParams ? searchParamsToQuery(navParams) : { dateField: 'closed' };
  const trades = useTrades(tableQuery, !!navParams);

  const toggleSort = (key?: SortKey) => {
    if (!key) return;
    if (key === sortBy) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(key);
      setSortDir('desc');
    }
  };
  const openTrade = (id: string) => {
    if (navParams) navigate({ pathname: `/trades/${id}`, search: navParams.toString() });
  };

  const dateLabel = new Intl.DateTimeFormat(settings.locale, {
    timeZone: 'UTC',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(`${date}T00:00:00Z`));

  return (
    <div className="stack">
      <div className="row" data-tour="day-nav">
        <Link to={{ pathname: '/calendar', search: backSearch }} className="btn btn-sm">
          {t('calendar.day.back')}
        </Link>
        <div className="spacer" style={{ flex: 1 }} />
        <h1 className={styles.calendarDayTitle}>{dateLabel}</h1>
        <div className="spacer" style={{ flex: 1 }} />
        <button className="btn btn-sm" disabled={!prevDate} onClick={() => prevDate && goTo(prevDate)}>
          {t('calendar.day.prev')}
        </button>
        <button className="btn btn-sm" disabled={!nextDate} onClick={() => nextDate && goTo(nextDate)}>
          {t('calendar.day.next')}
        </button>
      </div>

      {day.isLoading ? (
        <LoadingState />
      ) : day.isError || !day.data ? (
        <ErrorState onRetry={() => void day.refetch()} />
      ) : day.data.stats.tradeCount === 0 ? (
        <>
          {/* Intention + readiness gate + emotions + notes are journalled per day, independent of trades (e.g. pre-market). */}
          <div className="stack" data-tour="day-journal">
            <DailyIntention date={date} intention={day.data.plan?.intention ?? null} variant="card" />
            <DayReadinessCard date={date} checkedIds={day.data.readiness} />
            <DayEmotionsCard date={date} emotions={day.data.emotions} />
            <DayNotesCard date={date} notes={day.data.notes} />
            <MissedTradesCard date={date} />
          </div>
          <div className="card">
            <EmptyState message={t('calendar.day.noTrades')} />
          </div>
        </>
      ) : (
        (() => {
          const d = day.data;
          const currency = d.stats.currency ?? undefined;
          const contracts = d.contracts;
          const selected = contracts[Math.min(contractIdx, contracts.length - 1)];
          const intervalSec = effectiveChartIntervalSeconds(settings.chartInterval, selected?.market.resolution);
          const dayBars = selected ? aggregateBars(selected.market.bars, intervalSec) : [];
          const sessionBounds = computeReplayBounds(dayBars);
          const sessionReplayCutoffTs =
            replayOpen && dayBars.length > 0
              ? (dayBars[Math.min(sessionBounds.endIndex, Math.max(sessionBounds.startIndex, replayCursor))]?.time ?? null)
              : null;

          return (
            <div className="detail-layout">
              {/* Right column: day journaling + AI analysis (stacks on top on mobile). */}
              <aside className="detail-side">
                {/* Intention + readiness gate + emotions + notes are journalled per day, independent of trades (e.g. pre-market). */}
                <div className="stack" data-tour="day-journal">
                  <DailyIntention date={date} intention={d.plan?.intention ?? null} variant="card" />
                  <DayReadinessCard date={date} checkedIds={d.readiness} />
                  <DayEmotionsCard date={date} emotions={d.emotions} />
                  <DayNotesCard date={date} notes={d.notes} />
                  <MissedTradesCard date={date} />
                </div>
                <AiInsightsPanel scopeType="day" scopeKey={date} params={{ accountIds }} />
              </aside>

              <div className="detail-main">
                {/* Chart of the day's executions, per contract */}
                <div className="card">
                  <div className="card-header">
                    <h2>{t('calendar.day.chart')}</h2>
                    <div className="spacer" style={{ flex: 1 }} />
                    {selected && selected.markers.length > 0 && (
                      <>
                        <IntervalSelector
                          value={settings.chartInterval}
                          onChange={(k) => void update({ chartInterval: k })}
                        />
                        {dayBars.length > 0 && (
                          <button
                            type="button"
                            className={`btn btn-sm${replayOpen ? ' btn-primary' : ''}`}
                            onClick={() => {
                              if (replayOpen) {
                                setReplayOpen(false);
                                setReplayPlaying(false);
                              } else {
                                setReplayCursor(sessionBounds.startIndex);
                                setReplayPlaying(false);
                                setReplayOpen(true);
                              }
                            }}
                          >
                            {replayOpen ? t('replay.active') : t('replay.sessionButton')}
                          </button>
                        )}
                      </>
                    )}
                    {contracts.length > 1 && (
                      <div className="segmented">
                        {contracts.map((c, i) => (
                          <button
                            key={c.contractSymbol}
                            className={i === Math.min(contractIdx, contracts.length - 1) ? 'active' : ''}
                            onClick={() => setContractIdx(i)}
                          >
                            {c.contractSymbol}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="card-body">
                    {selected && selected.markers.length > 0 ? (
                      <>
                        {replayOpen && dayBars.length > 0 && (
                          <ChartReplayControls
                            bars={dayBars}
                            markers={selected.markers}
                            bounds={sessionBounds}
                            cursorIndex={replayCursor}
                            playing={replayPlaying}
                            speed={replaySpeed}
                            locale={settings.locale}
                            timeZone={settings.displayTimezone}
                            onCursorChange={setReplayCursor}
                            onPlayingChange={setReplayPlaying}
                            onSpeedChange={setReplaySpeed}
                            onExit={() => {
                              setReplayOpen(false);
                              setReplayPlaying(false);
                            }}
                          />
                        )}
                        <DayExecutionsChart
                          bars={dayBars}
                          markers={selected.markers}
                          tickSize={selected.tickSize}
                          intervalSec={intervalSec}
                          theme={settings.theme}
                          locale={settings.locale}
                          timeZone={settings.displayTimezone}
                          chartColors={settings.chartColors}
                          replayCutoffTs={sessionReplayCutoffTs}
                        />
                        <div className="chart-attribution-bar">
                          <BrandStamp />
                          <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
                            {t('detail.chart.attribution')}
                          </a>
                        </div>
                      </>
                    ) : (
                      <div className="chart-empty">{t('calendar.day.noMarketData')}</div>
                    )}
                  </div>
                </div>

                {/* Day stats */}
                <div className="card">
                  <div className="card-header">
                    <h2>{t('calendar.day.stats')}</h2>
                    <div className="spacer" />
                    <BrandStamp />
                  </div>
                  <div className="card-body">
                    <div className="stat-grid">
                      <Stat
                        label={t('calendar.stats.netPnl')}
                        node={
                          <CockpitPnl
                            value={d.stats.netPnl}
                            currency={currency}
                            r={d.stats.netR ?? null}
                            rEstimated={(d.stats.estimatedTrades ?? 0) > 0}
                            rTitle={rTotalTitle(t, d.stats.estimatedTrades ?? 0)}
                          />
                        }
                      />
                      <Stat label={t('calendar.stats.grossPnl')} node={<Pnl value={d.stats.grossPnl} currency={currency} />} />
                      <Stat label={t('calendar.stats.trades')} value={String(d.stats.tradeCount)} />
                      <Stat
                        label={t('calendar.stats.winRate')}
                        value={`${f.percent(d.stats.winRate)} (${d.stats.wins}/${d.stats.losses})`}
                      />
                      <Stat
                        label={t('calendar.stats.profitFactor')}
                        value={d.stats.profitFactor !== null ? f.number(d.stats.profitFactor, 2) : '—'}
                      />
                      <Stat
                        label={t('calendar.stats.maxRunUp')}
                        node={<MaskedPnl><span className="pnl-positive">{f.currency(d.stats.maxRunUp, currency ?? 'USD')}</span></MaskedPnl>}
                      />
                      <Stat
                        label={t('calendar.stats.maxRunDown')}
                        node={<MaskedPnl><span className="pnl-negative">{f.currency(-d.stats.maxRunDown, currency ?? 'USD')}</span></MaskedPnl>}
                      />
                      <ExcursionStats stats={d.stats} currency={currency} />
                      <Stat label={t('calendar.stats.largestWin')} node={<Pnl value={d.stats.largestWin} currency={currency} />} />
                      <Stat label={t('calendar.stats.largestLoss')} node={<Pnl value={d.stats.largestLoss} currency={currency} />} />
                      <Stat label={t('calendar.stats.avgWin')} node={<Pnl value={d.stats.avgWin} currency={currency} />} />
                      <Stat label={t('calendar.stats.avgLoss')} node={<Pnl value={d.stats.avgLoss} currency={currency} />} />
                      <Stat label={t('calendar.stats.expectancy')} node={<Pnl value={d.stats.expectancy} currency={currency} />} />
                      <Stat label={t('calendar.stats.volume')} value={String(d.stats.totalVolume)} />
                      <Stat
                        label={t('calendar.stats.commissions')}
                        node={<MaskedPnl>{f.currency(d.stats.totalCommission + d.stats.totalFees, currency ?? 'USD')}</MaskedPnl>}
                      />
                    </div>
                    {d.pnlCurve.length > 1 && (
                      <div className={styles.dayCurve}>
                        <DayPnlCurve
                          points={d.pnlCurve}
                          theme={settings.theme}
                          locale={settings.locale}
                          timeZone={settings.displayTimezone}
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Per-account cards — the same ones the Cockpit rail shows live, so the
                    day's peak P/L per account (what an intraday trailing drawdown trails)
                    is still readable after the session. `?? []` keeps the page alive on an
                    older API payload (mid-deploy / dev recompile) that predates the field. */}
                {(d.accounts ?? []).length > 0 && (
                  <div className="card">
                    <div className="card-header">
                      <h2>{t('cockpit.accounts.title')}</h2>
                    </div>
                    <div className="card-body">
                      <AccountDayGrid accounts={d.accounts} currency={currency ?? 'USD'} />
                    </div>
                  </div>
                )}

                {/* The day's flat-to-flat trades */}
                <div className="card">
                  <div className="card-header">
                    <h2>{t('calendar.day.trades')}</h2>
                  </div>
                  {trades.isLoading ? (
                    <LoadingState />
                  ) : trades.isError ? (
                    <ErrorState onRetry={() => void trades.refetch()} />
                  ) : !trades.data || trades.data.length === 0 ? (
                    <EmptyState message={t('calendar.day.noTrades')} />
                  ) : (
                    <TradesTable
                      trades={trades.data}
                      sortBy={sortBy}
                      sortDir={sortDir}
                      onToggleSort={toggleSort}
                      onOpen={openTrade}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
}

/**
 * The day's excursion extremes: the best unrealized profit and the worst heat any single
 * trade reached (peaks of individual trades, not of the day's curve). Excursion needs
 * market data, so when only some trades carry it the coverage is shown inline — otherwise
 * a partial max would read as the whole day's.
 */
function ExcursionStats({ stats, currency }: { stats: CalendarDayStatsDto; currency?: string }): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const cur = currency ?? 'USD';
  const coverage =
    stats.excursionTrades < stats.tradeCount ? (
      <span className="subtle">
        {' '}
        {t('calendar.stats.excursionCoverage', { n: stats.excursionTrades, total: stats.tradeCount })}
      </span>
    ) : null;
  return (
    <>
      <Stat
        label={t('calendar.stats.maxMfe')}
        info="info.calendar.excursion"
        node={
          stats.maxMfeUsd !== null ? (
            <>
              <MaskedPnl>
                <span className="pnl-positive">{f.currency(stats.maxMfeUsd, cur)}</span>
              </MaskedPnl>
              {coverage}
            </>
          ) : (
            <Dash />
          )
        }
      />
      <Stat
        label={t('calendar.stats.maxMae')}
        info="info.calendar.excursion"
        node={
          stats.maxMaeUsd !== null ? (
            <>
              <MaskedPnl>
                <span className="pnl-negative">{f.currency(-stats.maxMaeUsd, cur)}</span>
              </MaskedPnl>
              {coverage}
            </>
          ) : (
            <Dash />
          )
        }
      />
      {stats.maxPostExitMfeUsd != null && (
        <Stat
          label={t('calendar.stats.maxPostMfe')}
          node={
            <MaskedPnl>
              <span className="pnl-positive">{f.currency(stats.maxPostExitMfeUsd, cur)}</span>
            </MaskedPnl>
          }
        />
      )}
    </>
  );
}
