import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  BREAKDOWN_DIMENSIONS,
  CONFIDENCE_UNRATED,
  dayBoundsUtc,
  localPartsInTz,
  tradingDateInTz,
  type AnalyticsQuery,
  type BreakdownDimension,
  type ConfidenceFilterValue,
  type ExitType,
  type TradeConfidence,
  type TradeDirection,
  type TradePlanning,
} from '@trading-journal/shared';
import {
  useAccounts,
  useAnalyticsSummary,
  usePlaybooks,
  useTags,
  useUsedInstruments,
} from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { useFormat } from '../hooks/useFormat';
import { BrandStamp } from '../components/BrandMark';
import { SelectMenu } from '../components/SelectMenu';
import { Stat } from '../components/Stat';
import { MaskedPnl, Pnl } from '../components/values';
import { EquityCurveChart } from '../components/EquityCurveChart';
import { DrawdownChart } from '../components/DrawdownChart';
import { PnlHistogram } from '../components/PnlHistogram';
import { BreakdownReport } from '../components/BreakdownReport';
import {
  ReportMoreFilters,
  filterPatchFromBreakdown,
  type ReportExtraFilters,
} from '../components/ReportMoreFilters';
import { sortTags } from '../utils/tagGroups';
import { PlaybookEdgeCard } from '../components/PlaybookEdgeCard';
import { ConfidenceCalibrationCard } from '../components/ConfidenceCalibrationCard';
import { ERatioCard } from '../components/ERatioCard';
import { EdgeDecayCard } from '../components/EdgeDecayCard';
import { CohortCompareCard } from '../components/CohortCompareCard';
import { CrossAnalysisMatrixCard } from '../components/CrossAnalysisMatrixCard';
import { TradeScatterCard } from '../components/TradeScatterCard';
import { RollingTrendsCard } from '../components/RollingTrendsCard';
import { AiInsightsPanel } from '../components/AiInsightsPanel';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { InfoTip } from '../components/InfoTip';
import { ACCOUNTS_NONE } from './tradesQuery';
import type { AiScopeType } from '@trading-journal/shared';

const RANGE_PRESETS = ['thisWeek', 'thisMonth', 'last30', 'quarter', 'ytd', 'all', 'custom'] as const;
type RangePreset = (typeof RANGE_PRESETS)[number];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Shift a "YYYY-MM-DD" date by a number of days (UTC-midnight math, DST-free). */
function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Resolve a preset (or a custom range) to a half-open [from, to) ISO window, using
 * `dayBoundsUtc` so the bounds are byte-identical to the calendar's day boundaries
 * (and to the backend's `closedAtUtc` filter). 'all' returns no bounds.
 */
function rangeBounds(
  preset: RangePreset,
  today: string,
  tz: string,
  weekday: number,
  customFrom: string,
  customTo: string,
): { from?: string; to?: string } {
  if (preset === 'all') return {};
  if (preset === 'custom') {
    return {
      from: customFrom ? new Date(dayBoundsUtc(customFrom, tz).fromMs).toISOString() : undefined,
      to: customTo ? new Date(dayBoundsUtc(customTo, tz).toMs).toISOString() : undefined,
    };
  }
  let start: string;
  switch (preset) {
    case 'thisWeek':
      start = shiftYmd(today, -weekday);
      break;
    case 'thisMonth':
      start = `${today.slice(0, 7)}-01`;
      break;
    case 'last30':
      start = shiftYmd(today, -29);
      break;
    case 'quarter': {
      const qStartMonth = Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1;
      start = `${today.slice(0, 4)}-${pad2(qStartMonth)}-01`;
      break;
    }
    case 'ytd':
    default:
      start = `${today.slice(0, 4)}-01-01`;
      break;
  }
  return {
    from: new Date(dayBoundsUtc(start, tz).fromMs).toISOString(),
    to: new Date(dayBoundsUtc(today, tz).toMs).toISOString(),
  };
}

export function ReportsPage(): JSX.Element {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const f = useFormat();
  const [searchParams, setSearchParams] = useSearchParams();

  const tz = settings.displayTimezone;
  const today = tradingDateInTz(Date.now(), tz);
  const weekday = localPartsInTz(Date.now(), tz).weekday;

  const range = (searchParams.get('range') as RangePreset | null) ?? 'thisMonth';
  const customFrom = searchParams.get('from') ?? '';
  const customTo = searchParams.get('to') ?? '';
  // Account selection: absent ⇒ all (default), `none` ⇒ explicit none (empty report),
  // else the listed subset.
  const accountsParam = searchParams.get('accounts');
  const noneSelected = accountsParam === ACCOUNTS_NONE;
  const accountIds = noneSelected
    ? []
    : (accountsParam ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const symbol = searchParams.get('symbol') ?? '';
  const net = searchParams.get('net') !== '0';
  // Statistical unit: per-account trade rows (default) or copy-fleet decisions — the
  // honest sample size when the same decision is mirrored across many accounts.
  const unit = searchParams.get('unit') === 'decision' ? ('decision' as const) : ('trade' as const);
  // P/L denomination (§4.8): dollars (default), points, or ticks — size-normalized units.
  const denomParam = searchParams.get('denom');
  const denom: NonNullable<AnalyticsQuery['denom']> =
    denomParam === 'points' || denomParam === 'ticks' ? denomParam : 'currency';
  const dimension = (searchParams.get('dim') as BreakdownDimension | null) ?? 'dayOfWeek';
  const secondaryDimParam = searchParams.get('subdim') as BreakdownDimension | null;
  const secondaryDimension: BreakdownDimension | null =
    secondaryDimParam &&
    (BREAKDOWN_DIMENSIONS as readonly string[]).includes(secondaryDimParam) &&
    secondaryDimParam !== dimension
      ? secondaryDimParam
      : null;

  const splitParam = (key: string): string[] | undefined => {
    const raw = searchParams.get(key);
    if (!raw) return undefined;
    const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
    return list.length ? list : undefined;
  };
  const splitNumParam = (key: string): number[] | undefined => {
    const list = splitParam(key);
    if (!list) return undefined;
    const nums = list.map(Number).filter((n) => Number.isInteger(n));
    return nums.length ? nums : undefined;
  };
  const splitConfParam = (): ConfidenceFilterValue[] | undefined => {
    const list = splitParam('conf');
    if (!list) return undefined;
    return list.map((s) => (s === CONFIDENCE_UNRATED ? CONFIDENCE_UNRATED : (Number(s) as TradeConfidence)));
  };

  const extraFilters: ReportExtraFilters = {
    playbookIds: splitParam('pb'),
    strategyTagIds: splitParam('strat'),
    emotionTagIds: splitParam('emo'),
    directions: splitParam('dir') as TradeDirection[] | undefined,
    sessions: splitParam('sess') as ('premarket' | 'rth' | 'overnight')[] | undefined,
    hours: splitNumParam('hr'),
    daysOfWeek: splitNumParam('dow'),
    plannings: splitParam('plan') as (TradePlanning | '__untagged__')[] | undefined,
    confidences: splitConfParam(),
    exitTypes: splitParam('exit') as (ExitType | '__untagged__')[] | undefined,
    dayTypes: splitParam('dt'),
    econDays: splitParam('econ'),
    durationBuckets: splitParam('dur'),
  };

  const accounts = useAccounts();
  const instruments = useUsedInstruments();
  const playbooksQuery = usePlaybooks();
  const tagsQuery = useTags();
  const strategyTags = useMemo(
    () => sortTags((tagsQuery.data ?? []).filter((tg) => tg.type === 'strategy')),
    [tagsQuery.data],
  );
  const emotionTags = useMemo(
    () => sortTags((tagsQuery.data ?? []).filter((tg) => tg.type === 'emotion')),
    [tagsQuery.data],
  );
  const allIds = (accounts.data ?? []).map((a) => a.id);
  const effectiveSelected = noneSelected ? [] : accountIds.length ? accountIds : allIds;

  const bounds = useMemo(
    () => rangeBounds(range, today, tz, weekday, customFrom, customTo),
    [range, today, tz, weekday, customFrom, customTo],
  );

  const query: AnalyticsQuery = {
    accountIds,
    symbolRoot: symbol || undefined,
    from: bounds.from,
    to: bounds.to,
    net,
    unit,
    denom,
    ...extraFilters,
  };

  const summary = useAnalyticsSummary(query, !noneSelected);

  const setParams = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setSearchParams(next, { replace: true });
  };

  const updateExtraFilters = (patch: Partial<ReportExtraFilters>) => {
    const urlPatch: Record<string, string | undefined> = {};
    const mapArr = (paramKey: string, val: readonly (string | number)[] | undefined) => {
      urlPatch[paramKey] = val && val.length ? val.join(',') : undefined;
    };
    if ('playbookIds' in patch) mapArr('pb', patch.playbookIds);
    if ('strategyTagIds' in patch) mapArr('strat', patch.strategyTagIds);
    if ('emotionTagIds' in patch) mapArr('emo', patch.emotionTagIds);
    if ('directions' in patch) mapArr('dir', patch.directions);
    if ('sessions' in patch) mapArr('sess', patch.sessions);
    if ('hours' in patch) mapArr('hr', patch.hours);
    if ('daysOfWeek' in patch) mapArr('dow', patch.daysOfWeek);
    if ('plannings' in patch) mapArr('plan', patch.plannings);
    if ('confidences' in patch) mapArr('conf', patch.confidences);
    if ('exitTypes' in patch) mapArr('exit', patch.exitTypes);
    if ('dayTypes' in patch) mapArr('dt', patch.dayTypes);
    if ('econDays' in patch) mapArr('econ', patch.econDays);
    if ('durationBuckets' in patch) mapArr('dur', patch.durationBuckets);
    setParams(urlPatch);
  };

  const clearExtraFilters = () =>
    setParams({
      pb: undefined,
      strat: undefined,
      emo: undefined,
      dir: undefined,
      sess: undefined,
      hr: undefined,
      dow: undefined,
      plan: undefined,
      conf: undefined,
      exit: undefined,
      dt: undefined,
      econ: undefined,
      dur: undefined,
    });

  const secondaryDimOptions = [
    { value: '', label: t('reports.breakdown.noSecondary') },
    ...BREAKDOWN_DIMENSIONS.filter((d) => d !== dimension).map((d) => ({
      value: d,
      label: t(`reports.dim.${d}`),
    })),
  ];

  const rangeOptions = RANGE_PRESETS.map((r) => ({ value: r, label: t(`reports.range.${r}`) }));
  const symbolOptions = [
    { value: '', label: t('trades.filters.allSymbols') },
    ...(instruments.data ?? []).map((i) => ({ value: i.symbolRoot, label: i.symbolRoot })),
  ];
  const dimOptions = BREAKDOWN_DIMENSIONS.map((d) => ({ value: d, label: t(`reports.dim.${d}`) }));

  // AI scope: a single selected account is analyzed as that account; otherwise the
  // whole report window. The scopeKey is a deterministic string the client can
  // rebuild on reload (so history/dedupe line up with the server).
  const aiScope: AiScopeType = effectiveSelected.length === 1 ? 'account' : 'report';
  const aiScopeKey =
    aiScope === 'account'
      ? effectiveSelected[0]!
      : `report|${[...accountIds].sort().join(',')}|${symbol}|${bounds.from ?? ''}|${bounds.to ?? ''}|${net ? 'net' : 'gross'}`;
  const aiParams = {
    accountIds: aiScope === 'account' ? [effectiveSelected[0]!] : accountIds,
    symbolRoot: symbol || undefined,
    from: bounds.from,
    to: bounds.to,
    net,
  };

  const stats = summary.data?.stats;
  const maeStop = summary.data?.maeStop ?? null;
  const sequence = summary.data?.sequence ?? null;
  const monteCarlo = summary.data?.monteCarlo ?? null;
  const eRatio = summary.data?.eRatio ?? null;
  const edgeDecay = summary.data?.edgeDecay ?? null;
  const currency = summary.data?.currency ?? undefined;
  const cur = currency ?? 'USD';
  // Denomination-aware P/L rendering (§4.8): dollars, or size-normalized points / ticks.
  // Ratios (profit factor, win rate, R) and durations are unit-free and stay unchanged.
  const money = (v: number): string =>
    denom === 'currency'
      ? f.currency(v, cur)
      : `${f.number(v === 0 ? 0 : v, denom === 'ticks' ? 1 : 2)} ${t(`reports.unit.${denom}`)}`; // v===0 collapses -0
  const DPnl = ({ value }: { value: number | null }): JSX.Element =>
    denom === 'currency' ? (
      <Pnl value={value} currency={currency} />
    ) : (
      <MaskedPnl>
        <span className={value != null && value >= 0 ? 'pnl-positive' : value != null ? 'pnl-negative' : undefined}>
          {value === null ? '—' : money(value)}
        </span>
      </MaskedPnl>
    );
  const hasExcursion =
    stats && (stats.avgMfeUsd !== null || stats.avgMaeUsd !== null || stats.avgMfeEfficiency !== null);

  return (
    <div className="stack">
      <div className="page-header">
        <h1>{t('reports.title')}</h1>
        {/* A disabled (none-selected) query keeps its last result; gate on noneSelected
            so the headline total doesn't show stale numbers behind the empty state. */}
        {!noneSelected && stats && (
          <span className="muted">
            {t(unit === 'decision' ? 'reports.headlineDecisions' : 'reports.headline', { count: stats.tradeCount })}:{' '}
            <DPnl value={stats.netPnl} />
          </span>
        )}
      </div>

      {/* Filters */}
      <div className="toolbar" data-tour="reports-toolbar">
        <div className="field">
          <label>{t('reports.filters.dateRange')}</label>
          <SelectMenu value={range} options={rangeOptions} onChange={(v) => setParams({ range: v })} ariaLabel={t('reports.filters.dateRange')} />
        </div>
        {range === 'custom' && (
          <>
            <div className="field">
              <label>{t('reports.filters.from')}</label>
              <input className="input" type="date" value={customFrom} max={today} onChange={(e) => setParams({ from: e.target.value })} />
            </div>
            <div className="field">
              <label>{t('reports.filters.to')}</label>
              <input className="input" type="date" value={customTo} max={today} onChange={(e) => setParams({ to: e.target.value })} />
            </div>
          </>
        )}
        <div className="field">
          <label>{t('trades.filters.symbol')}</label>
          <SelectMenu value={symbol} options={symbolOptions} onChange={(v) => setParams({ symbol: v || undefined })} ariaLabel={t('trades.filters.symbol')} />
        </div>
        <div className="field">
          <label>{t('reports.filters.basis')} <InfoTip k="info.reports.basis" /></label>
          <div className="segmented">
            <button className={net ? 'active' : ''} onClick={() => setParams({ net: undefined })}>
              {t('reports.basis.net')}
            </button>
            <button className={!net ? 'active' : ''} onClick={() => setParams({ net: '0' })}>
              {t('reports.basis.gross')}
            </button>
          </div>
        </div>
        <div className="field">
          <label>{t('reports.filters.unit')} <InfoTip k="info.reports.unit" /></label>
          <div className="segmented">
            <button className={unit === 'trade' ? 'active' : ''} onClick={() => setParams({ unit: undefined })}>
              {t('reports.unit.trades')}
            </button>
            <button className={unit === 'decision' ? 'active' : ''} onClick={() => setParams({ unit: 'decision' })}>
              {t('reports.unit.decisions')}
            </button>
          </div>
        </div>
        <div className="field">
          <label>{t('reports.filters.denom')} <InfoTip k="info.reports.denom" /></label>
          <div className="segmented">
            <button className={denom === 'currency' ? 'active' : ''} onClick={() => setParams({ denom: undefined })}>
              {t('reports.denom.currency')}
            </button>
            <button className={denom === 'points' ? 'active' : ''} onClick={() => setParams({ denom: 'points' })}>
              {t('reports.denom.points')}
            </button>
            <button className={denom === 'ticks' ? 'active' : ''} onClick={() => setParams({ denom: 'ticks' })}>
              {t('reports.denom.ticks')}
            </button>
          </div>
        </div>
      </div>

      <ReportMoreFilters
        filters={extraFilters}
        playbooks={playbooksQuery.data ?? []}
        strategyTags={strategyTags}
        emotionTags={emotionTags}
        onChange={updateExtraFilters}
        onClearAll={clearExtraFilters}
      />

      {noneSelected ? (
        <div className="card">
          <EmptyState message={t('filters.noneSelectedResults')} />
        </div>
      ) : summary.isLoading ? (
        <LoadingState />
      ) : summary.isError || !stats ? (
        <ErrorState onRetry={() => void summary.refetch()} />
      ) : stats.tradeCount === 0 ? (
        <div className="card">
          <EmptyState message={t('reports.empty')} />
        </div>
      ) : (
        <div className="detail-layout">
          {/* Right column: AI analysis of the current window / account (stacks on top on mobile). */}
          <aside className="detail-side" data-tour="reports-ai">
            <AiInsightsPanel scopeType={aiScope} scopeKey={aiScopeKey} params={aiParams} />
          </aside>

          <div className="detail-main">
            {/* Overview scorecard */}
            <div className="card" data-tour="reports-overview">
              <div className="card-header">
                <h2>{t('reports.section.overview')} <InfoTip k="info.reports.overview" /></h2>
                <div className="spacer" />
                <BrandStamp />
              </div>
              <div className="card-body">
                <div className="stat-grid">
                  <Stat label={t('calendar.stats.netPnl')} node={<DPnl value={stats.netPnl} />} />
                  <Stat label={t('calendar.stats.grossPnl')} node={<DPnl value={stats.grossPnl} />} />
                  <Stat
                    label={t(unit === 'decision' ? 'reports.unit.decisions' : 'calendar.stats.trades')}
                    value={String(stats.tradeCount)}
                  />
                  <Stat label={t('calendar.stats.winRate')} value={`${f.percent(stats.winRate)} (${stats.wins}/${stats.losses})`} />
                  <Stat label={t('calendar.stats.profitFactor')} value={stats.profitFactor !== null ? f.number(stats.profitFactor, 2) : '—'} />
                  <Stat label={t('reports.stats.payoffRatio')} value={stats.payoffRatio !== null ? f.number(stats.payoffRatio, 2) : '—'} />
                  <Stat label={t('calendar.stats.expectancy')} node={<DPnl value={stats.expectancy} />} />
                  <Stat label={t('calendar.stats.avgWin')} node={<DPnl value={stats.avgWin} />} />
                  <Stat label={t('calendar.stats.avgLoss')} node={<DPnl value={stats.avgLoss} />} />
                  <Stat label={t('calendar.stats.largestWin')} node={<DPnl value={stats.largestWin} />} />
                  <Stat label={t('calendar.stats.largestLoss')} node={<DPnl value={stats.largestLoss} />} />
                  <Stat label={t('calendar.stats.maxRunUp')} node={<MaskedPnl><span className="pnl-positive">{money(stats.maxRunUp)}</span></MaskedPnl>} />
                  <Stat label={t('calendar.stats.maxRunDown')} node={<MaskedPnl><span className="pnl-negative">{money(-stats.maxRunDown)}</span></MaskedPnl>} />
                  <Stat label={t('reports.stats.avgDuration')} value={stats.avgDurationSec !== null ? f.duration(stats.avgDurationSec) : '—'} />
                  <Stat label={t('calendar.stats.volume')} value={String(stats.totalVolume)} />
                  <Stat label={t('calendar.stats.commissions')} node={<MaskedPnl>{money(stats.totalCommission + stats.totalFees)}</MaskedPnl>} />
                </div>
              </div>
            </div>

            {/* Equity & drawdown */}
            {summary.data && summary.data.equity.length > 1 && (
              <div className="card">
                <div className="card-header">
                  <h2>{t('reports.section.equity')} <InfoTip k="info.reports.equity" /></h2>
                  <div className="spacer" />
                  <BrandStamp />
                </div>
                <div className="card-body">
                  <EquityCurveChart points={summary.data.equity} theme={settings.theme} locale={settings.locale} timeZone={tz} />
                  <h3 className="report-subhead">{t('reports.section.drawdown')}</h3>
                  <DrawdownChart points={summary.data.equity} theme={settings.theme} locale={settings.locale} timeZone={tz} />
                </div>
              </div>
            )}

            {/* P/L distribution + streaks */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.distribution')} <InfoTip k="info.reports.distribution" /></h2>
              </div>
              <div className="card-body">
                <PnlHistogram
                  buckets={summary.data?.histogram ?? []}
                  currency={denom === 'currency' ? currency : undefined}
                  suffix={denom === 'currency' ? undefined : ` ${t(`reports.unit.${denom}`)}`}
                />
                <div className="stat-grid report-streaks">
                  <Stat label={t('reports.stats.maxWinStreak')} value={String(stats.maxWinStreak)} />
                  <Stat label={t('reports.stats.maxLossStreak')} value={String(stats.maxLossStreak)} />
                  <Stat label={t('reports.stats.scratches')} value={String(stats.scratches)} />
                </div>
              </div>
            </div>

            {/* R-multiples — quietly partial: rendered only when the window has trades
                with an attributable initial stop (mental-stop trades never nag). */}
            {stats.rCount > 0 && (
              <div className="card">
                <div className="card-header">
                  <h2>{t('reports.section.rMultiples')} <InfoTip k="info.reports.rMultiples" /></h2>
                  <span className="muted">
                    {t('reports.stats.rCoverage', {
                      count: stats.rCount,
                      percent: f.percent(stats.rCoverage ?? 0),
                    })}
                    {/* A mostly-modelled sample must never read as a measured one. */}
                    {stats.rEstimatedCount > 0 && (
                      <>
                        {' · '}
                        <span title={t('reports.stats.rEstimatedTitle')}>
                          {t('reports.stats.rEstimated', { count: stats.rEstimatedCount })}
                        </span>
                      </>
                    )}
                  </span>
                </div>
                <div className="card-body">
                  <div className="stat-grid">
                    <Stat
                      label={t('reports.stats.avgR')}
                      node={
                        stats.avgR !== null ? (
                          <span className={stats.avgR > 0 ? 'pnl-positive' : stats.avgR < 0 ? 'pnl-negative' : undefined}>
                            {f.signed(stats.avgR)}R
                          </span>
                        ) : (
                          <span>—</span>
                        )
                      }
                    />
                    <Stat
                      label={t('reports.stats.avgWinR')}
                      node={<span className="pnl-positive">{stats.avgWinR !== null ? `${f.signed(stats.avgWinR)}R` : '—'}</span>}
                    />
                    <Stat
                      label={t('reports.stats.avgLossR')}
                      node={<span className="pnl-negative">{stats.avgLossR !== null ? `${f.signed(stats.avgLossR)}R` : '—'}</span>}
                    />
                  </div>
                  {(summary.data?.rHistogram.length ?? 0) > 1 && (
                    <>
                      <h3 className="report-subhead">{t('reports.section.rDistribution')}</h3>
                      <PnlHistogram buckets={summary.data?.rHistogram ?? []} suffix="R" />
                    </>
                  )}
                </div>
              </div>
            )}

            {/* MFE / MAE edge */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.excursion')} <InfoTip k="info.reports.excursion" /></h2>
              </div>
              <div className="card-body">
                {hasExcursion ? (
                  <div className="stat-grid">
                    <Stat label={t('reports.stats.avgMfe')} node={<MaskedPnl><span className="pnl-positive">{stats.avgMfeUsd !== null ? money(stats.avgMfeUsd) : '—'}</span></MaskedPnl>} />
                    <Stat label={t('reports.stats.avgMae')} node={<MaskedPnl><span className="pnl-negative">{stats.avgMaeUsd !== null ? money(-stats.avgMaeUsd) : '—'}</span></MaskedPnl>} />
                    <Stat label={t('reports.stats.mfeEfficiency')} value={stats.avgMfeEfficiency !== null ? f.percent(stats.avgMfeEfficiency) : '—'} />
                    <Stat label={t('reports.stats.avgGiveBack')} node={<MaskedPnl><span className="pnl-negative">{stats.avgGiveBackUsd !== null ? money(-stats.avgGiveBackUsd) : '—'}</span></MaskedPnl>} />
                    <Stat label={t('reports.stats.heatRatio')} value={stats.avgHeatRatio !== null ? f.number(stats.avgHeatRatio) : '—'} />
                    <Stat label={t('reports.stats.bestExitUplift')} node={stats.bestExitUpliftUsd !== null ? <MaskedPnl><span className={stats.bestExitUpliftUsd > 0 ? 'pnl-positive' : undefined}>{money(stats.bestExitUpliftUsd)}</span></MaskedPnl> : <>—</>} />
                    {stats.postExitCount > 0 && (
                      <>
                        <Stat
                          label={t('reports.stats.avgPostExitMfe')}
                          node={
                            <MaskedPnl>
                              <span className="pnl-positive">
                                {stats.avgPostExitMfeUsd !== null ? money(stats.avgPostExitMfeUsd) : '—'}
                              </span>
                            </MaskedPnl>
                          }
                        />
                        <Stat
                          label={t('reports.stats.medianPostExitMfe')}
                          node={
                            <MaskedPnl>
                              <span className="pnl-positive">
                                {stats.medianPostExitMfeUsd !== null ? money(stats.medianPostExitMfeUsd) : '—'}
                              </span>
                            </MaskedPnl>
                          }
                        />
                        <Stat
                          label={t('reports.stats.avgPostExitMae')}
                          node={
                            <MaskedPnl>
                              <span className="pnl-negative">
                                {stats.avgPostExitMaeUsd !== null ? money(-stats.avgPostExitMaeUsd) : '—'}
                              </span>
                            </MaskedPnl>
                          }
                        />
                      </>
                    )}
                  </div>
                ) : (
                  <EmptyState message={t('detail.stats.noExcursion')} />
                )}
              </div>
            </div>

            {/* MAE / stop analysis (Sweeney §4.2) */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.stopAnalysis')} <InfoTip k="reports.stopAnalysis.reading" /></h2>
              </div>
              <div className="card-body">
                {maeStop ? (
                  <div className="stack">
                    {maeStop.suggestedStopTicks !== null && (
                      <div className="stat-grid">
                        <Stat
                          label={t('reports.stats.suggestedStop')}
                          node={<MaskedPnl><span>{f.number(maeStop.suggestedStopTicks)} <span className="subtle">{t('reports.stopAnalysis.ticks')}</span></span></MaskedPnl>}
                        />
                        <Stat label={t('reports.stats.winnersKept')} value={maeStop.winnersKept !== null ? f.percent(maeStop.winnersKept) : '—'} />
                        <Stat label={t('reports.stats.losersCaught')} value={maeStop.losersCaught !== null ? f.percent(maeStop.losersCaught) : '—'} />
                      </div>
                    )}
                    <p className="subtle">{t('reports.stopAnalysis.hint', { coverage: f.percent(maeStop.coverage) })}</p>
                    <div className="table-wrap">
                      <table className="data">
                        <thead>
                          <tr>
                            <th>{t('reports.stopAnalysis.outcome')}</th>
                            <th className="num">{t('reports.stopAnalysis.n')}</th>
                            <th className="num">{t('reports.stopAnalysis.p50')}</th>
                            <th className="num">{t('reports.stopAnalysis.p75')}</th>
                            <th className="num">{t('reports.stopAnalysis.p90')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="pnl-positive">{t('reports.stopAnalysis.winners')}</td>
                            <td className="num">{maeStop.winnerCount}</td>
                            <td className="num"><MaskedPnl>{maeStop.winner ? f.number(maeStop.winner.p50) : '—'}</MaskedPnl></td>
                            <td className="num"><MaskedPnl>{maeStop.winner ? f.number(maeStop.winner.p75) : '—'}</MaskedPnl></td>
                            <td className="num"><MaskedPnl>{maeStop.winner ? f.number(maeStop.winner.p90) : '—'}</MaskedPnl></td>
                          </tr>
                          <tr>
                            <td className="pnl-negative">{t('reports.stopAnalysis.losers')}</td>
                            <td className="num">{maeStop.loserCount}</td>
                            <td className="num"><MaskedPnl>{maeStop.loser ? f.number(maeStop.loser.p50) : '—'}</MaskedPnl></td>
                            <td className="num"><MaskedPnl>{maeStop.loser ? f.number(maeStop.loser.p75) : '—'}</MaskedPnl></td>
                            <td className="num"><MaskedPnl>{maeStop.loser ? f.number(maeStop.loser.p90) : '—'}</MaskedPnl></td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <EmptyState message={t('reports.stopAnalysis.empty')} />
                )}
              </div>
            </div>

            {/* Disposition — hold time by outcome (§4.6) */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.disposition')} <InfoTip k="reports.disposition.hint" /></h2>
              </div>
              <div className="card-body">
                {stats && (stats.winnerHoldMedianSec !== null || stats.loserHoldMedianSec !== null) ? (
                  <div className="stat-grid">
                    <Stat label={t('reports.stats.winnerHold')} value={stats.winnerHoldMedianSec !== null ? f.duration(stats.winnerHoldMedianSec) : '—'} />
                    <Stat label={t('reports.stats.loserHold')} value={stats.loserHoldMedianSec !== null ? f.duration(stats.loserHoldMedianSec) : '—'} />
                    <Stat
                      label={t('reports.stats.dispositionRatio')}
                      node={
                        stats.dispositionRatio !== null ? (
                          <span className={stats.dispositionRatio > 1 ? 'pnl-negative' : 'pnl-positive'}>{f.number(stats.dispositionRatio)}×</span>
                        ) : (
                          <>—</>
                        )
                      }
                    />
                  </div>
                ) : (
                  <EmptyState message={t('reports.disposition.empty')} />
                )}
              </div>
            </div>

            {/* Sequence what-if (§4.4) */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.sequence')} <InfoTip k="info.reports.sequence" /></h2>
              </div>
              <div className="card-body">
                {sequence ? (
                  <div className="stack">
                    {sequence.rules.length > 0 ? (
                      <div className="table-wrap">
                        <table className="data">
                          <thead>
                            <tr>
                              <th>{t('reports.sequence.col.rule')}</th>
                              <th className="num">{t('reports.sequence.col.tradesCut')}</th>
                              <th className="num">{t('reports.sequence.col.days')}</th>
                              <th className="num">{t('reports.sequence.col.delta')}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {sequence.rules.map((r) => (
                              <tr key={`${r.rule}:${r.threshold}`}>
                                <td>{t(`reports.sequence.rule.${r.rule}`, { n: r.threshold })}</td>
                                <td className="num">{r.tradesRemoved}</td>
                                <td className="num">{r.daysAffected}</td>
                                <td className="num">
                                  <MaskedPnl>
                                    <span className={r.deltaUsd > 0 ? 'pnl-positive' : r.deltaUsd < 0 ? 'pnl-negative' : undefined}>
                                      {money(r.deltaUsd)}
                                    </span>
                                  </MaskedPnl>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="subtle">{t('reports.sequence.noRules')}</p>
                    )}

                    <p className="subtle">
                      {sequence.breakevenOrdinal !== null
                        ? t('reports.sequence.breakeven', { pos: sequence.breakevenOrdinal })
                        : t('reports.sequence.noBreakeven')}
                    </p>

                    <div className="table-wrap">
                      <h3 className="subtle" style={{ margin: '0 0 0.25rem' }}>{t('reports.sequence.ordinalsTitle')}</h3>
                      <table className="data">
                        <thead>
                          <tr>
                            <th>{t('reports.sequence.col.tradeNum')}</th>
                            <th className="num">{t('reports.sequence.col.count')}</th>
                            <th className="num">{t('reports.sequence.col.avgPnl')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sequence.ordinals.map((o) => (
                            <tr key={o.ordinal}>
                              <td>{o.overflow ? t('reports.sequence.overflow', { n: o.ordinal }) : `#${o.ordinal}`}</td>
                              <td className="num">{o.count}</td>
                              <td className="num">
                                <MaskedPnl>
                                  <span className={o.meanPnl > 0 ? 'pnl-positive' : o.meanPnl < 0 ? 'pnl-negative' : undefined}>{money(o.meanPnl)}</span>
                                </MaskedPnl>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <EmptyState message={t('reports.sequence.empty')} />
                )}
              </div>
            </div>

            {/* Monte Carlo — variance check (§4.5) */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.monteCarlo')} <InfoTip k="reports.monteCarlo.hint" /></h2>
              </div>
              <div className="card-body">
                {monteCarlo ? (
                  <div className="stack">
                    <p className="subtle">
                      {t('reports.monteCarlo.basis', { n: monteCarlo.sampleSize, iters: monteCarlo.iterations })}
                    </p>
                    <div className="stat-grid">
                      <Stat
                        label={t('reports.monteCarlo.terminalRange')}
                        node={
                          <MaskedPnl>
                            <span>
                              {money(monteCarlo.terminalP5)} <span className="subtle">…</span> {money(monteCarlo.terminalP95)}
                            </span>
                          </MaskedPnl>
                        }
                      />
                      <Stat label={t('reports.monteCarlo.terminalMedian')} node={<MaskedPnl><span className={monteCarlo.terminalP50 >= 0 ? 'pnl-positive' : 'pnl-negative'}>{money(monteCarlo.terminalP50)}</span></MaskedPnl>} />
                      <Stat label={t('reports.monteCarlo.probProfit')} value={f.percent(monteCarlo.probProfit)} />
                    </div>

                    {/* Drawdown variance verdict */}
                    <div className="stat-grid">
                      <Stat label={t('reports.monteCarlo.expectedDrawdown')} node={<MaskedPnl><span className="pnl-negative">{money(-monteCarlo.drawdownP50)} <span className="subtle">· p95 {money(-monteCarlo.drawdownP95)}</span></span></MaskedPnl>} />
                      <Stat label={t('reports.monteCarlo.actualDrawdown')} node={<MaskedPnl><span className="pnl-negative">{money(-monteCarlo.actualMaxDrawdown)}</span></MaskedPnl>} />
                      <Stat
                        label={t('reports.monteCarlo.drawdownVerdict')}
                        node={
                          <span className={monteCarlo.drawdownExceedanceProb < 0.05 ? 'pnl-negative' : 'pnl-positive'}>
                            {t(monteCarlo.drawdownExceedanceProb < 0.05 ? 'reports.monteCarlo.deep' : 'reports.monteCarlo.normal')}
                          </span>
                        }
                      />
                    </div>

                    {/* Losing-streak variance verdict */}
                    <div className="stat-grid">
                      <Stat label={t('reports.monteCarlo.expectedStreak')} node={<span>{monteCarlo.maxLossStreakP50} <span className="subtle">· p95 {monteCarlo.maxLossStreakP95}</span></span>} />
                      <Stat label={t('reports.monteCarlo.actualStreak')} value={String(monteCarlo.actualMaxLossStreak)} />
                      <Stat
                        label={t('reports.monteCarlo.streakVerdict')}
                        node={
                          <span className={monteCarlo.streakExceedanceProb >= 0.05 ? 'pnl-positive' : 'pnl-negative'}>
                            {t(monteCarlo.streakExceedanceProb >= 0.05 ? 'reports.monteCarlo.normal' : 'reports.monteCarlo.unusual')}
                          </span>
                        }
                      />
                    </div>
                  </div>
                ) : (
                  <EmptyState message={t('reports.monteCarlo.empty')} />
                )}
              </div>
            </div>

            {/* Playbook rule-edge: followed-vs-broken expectancy per rule (§4.7) */}
            <PlaybookEdgeCard query={query} currency={currency} />

            {/* Confidence calibration: does conviction at entry track results? */}
            <ConfidenceCalibrationCard query={query} currency={currency} denom={denom} />

            {/* E-ratio curves: ATR-normalized entry edge over holding time, per setup (§4.8) */}
            {eRatio && <ERatioCard data={eRatio} />}

            {/* Edge-decay: rolling expectancy + CUSUM change points with day-type attribution (§4.8) */}
            <EdgeDecayCard data={edgeDecay} currency={currency} />

            {/* Rolling N-trade performance trends (win rate, expectancy, profit factor) */}
            <RollingTrendsCard query={query} currency={currency} denom={denom} />

            {/* Interactive Trade Explorer scatter plot (MAE/MFE/Duration vs P&L) */}
            <TradeScatterCard query={query} currency={currency} denom={denom} />

            {/* Two-way cross-analysis heatmap matrix (Dimension A × Dimension B) */}
            <CrossAnalysisMatrixCard query={query} currency={currency} denom={denom} />

            {/* Cohort A-vs-B compare (§4.8) */}
            <CohortCompareCard query={query} currency={currency} denom={denom} />

            {/* Breakdown by dimension */}
            <div className="card">
              <div className="card-header">
                <h2>{t('reports.section.breakdown')} <InfoTip k="info.reports.breakdown" /></h2>
                <div className="spacer" style={{ flex: 1 }} />
                <div className="field field-inline">
                  <label>{t('reports.breakdown.dimension')}</label>
                  <SelectMenu value={dimension} options={dimOptions} onChange={(v) => setParams({ dim: v, subdim: v === secondaryDimension ? undefined : secondaryDimension ?? undefined })} ariaLabel={t('reports.breakdown.dimension')} />
                </div>
                <div className="field field-inline">
                  <label>{t('reports.breakdown.splitBy')}</label>
                  <SelectMenu
                    value={secondaryDimension ?? ''}
                    options={secondaryDimOptions}
                    onChange={(v) => setParams({ subdim: v || undefined })}
                    ariaLabel={t('reports.breakdown.splitBy')}
                  />
                </div>
              </div>
              <div className="card-body">
                <BreakdownReport
                  dimension={dimension}
                  secondaryDimension={secondaryDimension}
                  query={query}
                  currency={currency}
                  onFilterGroup={(dim, key) => {
                    const patch = filterPatchFromBreakdown(dim, key);
                    if (patch) updateExtraFilters(patch);
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
