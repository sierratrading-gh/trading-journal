import { useQuery } from '@tanstack/react-query';
import type {
  AiScopeType,
  AnalyticsQuery,
  BreakdownDimension,
  ImportBatchDto,
  MarketDataCoverageDto,
  MarketDataFilesPage,
  MarketDataFilesQuery,
  TradesQuery,
} from '@trading-journal/shared';
import { api } from '../api/client';

export const useTrades = (query: TradesQuery, enabled = true) =>
  useQuery({ queryKey: ['trades', query], queryFn: () => api.listTrades(query), enabled });

/** Query options for one trade — shared by the detail view and neighbour prefetch. */
export const tradeQuery = (id: string) => ({
  queryKey: ['trade', id] as const,
  queryFn: () => api.getTrade(id),
});

export const useTrade = (id: string) => useQuery(tradeQuery(id));

/**
 * Just one trade's notes log — far lighter than the full detail payload (no bars,
 * executions, or markers). Used by the close wizard's worst-trade step to pull what the
 * trader wrote in the moment into the lesson. Disabled while no trade is selected.
 */
export const useTradeNotes = (id: string | null) =>
  useQuery({
    queryKey: ['tradeNotes', id],
    queryFn: () => api.listNotes(id!),
    enabled: id != null,
  });

/** Per-day realized P/L for a month grid. Sorted ids keep the key stable across selection order. */
export const useCalendarMonth = (month: string, accountIds: string[], weekStart: 0 | 1, enabled = true) =>
  useQuery({
    queryKey: ['calendarMonth', month, [...accountIds].sort(), weekStart],
    queryFn: () => api.getCalendarMonth(month, accountIds, weekStart),
    // Disabled for an explicit "none" account selection (the page renders an empty
    // grid) — an *absent* selection still means "all accounts" and runs normally.
    enabled,
  });

/** Query options for one calendar day — shared by the day view and neighbour prefetch. */
export const calendarDayQuery = (date: string, accountIds: string[]) => ({
  queryKey: ['calendarDay', date, [...accountIds].sort()] as const,
  queryFn: () => api.getCalendarDay(date, accountIds),
});

/** Day-detail aggregates (stats, P/L curve, per-contract chart windows). */
export const useCalendarDay = (date: string, accountIds: string[]) =>
  // Empty selection ⇒ all accounts (see useCalendarMonth) — always enabled.
  useQuery(calendarDayQuery(date, accountIds));

const sortedList = <T extends string | number>(arr: readonly T[] | undefined): T[] =>
  arr && arr.length ? [...arr].sort() : [];

/** Normalize an analytics filter into a stable query key (sorted ids, nulls for absents). */
const analyticsKey = (q: AnalyticsQuery) => ({
  accounts: sortedList(q.accountIds),
  symbolRoot: q.symbolRoot ?? null,
  contractSymbol: q.contractSymbol ?? null,
  from: q.from ?? null,
  to: q.to ?? null,
  net: q.net !== false,
  unit: q.unit ?? 'trade',
  denom: q.denom ?? 'currency',
  playbookIds: sortedList(q.playbookIds),
  strategyTagIds: sortedList(q.strategyTagIds),
  emotionTagIds: sortedList(q.emotionTagIds),
  directions: sortedList(q.directions),
  sessions: sortedList(q.sessions),
  hours: sortedList(q.hours),
  daysOfWeek: sortedList(q.daysOfWeek),
  plannings: sortedList(q.plannings),
  confidences: sortedList(q.confidences),
  exitTypes: sortedList(q.exitTypes),
  dayTypes: sortedList(q.dayTypes),
  econDays: sortedList(q.econDays),
  durationBuckets: sortedList(q.durationBuckets),
});

/** Report overview: scorecard stats + equity/drawdown curve + P/L distribution. */
export const useAnalyticsSummary = (query: AnalyticsQuery, enabled = true) =>
  useQuery({
    queryKey: ['analyticsSummary', analyticsKey(query)],
    queryFn: () => api.getAnalyticsSummary(query),
    // Disabled for an explicit "none" account selection (the page shows an empty
    // report) — an absent selection means "all accounts" and runs normally.
    enabled,
  });

/** One report breakdown (by symbol, day-of-week, setup tag, …) with optional secondary split. */
export const useAnalyticsBreakdown = (
  dimension: BreakdownDimension,
  query: AnalyticsQuery,
  secondaryDimension?: BreakdownDimension | null,
) =>
  useQuery({
    queryKey: ['analyticsBreakdown', dimension, secondaryDimension ?? null, analyticsKey(query)],
    queryFn: () => api.getAnalyticsBreakdown(dimension, query, secondaryDimension),
  });

/** Followed-vs-broken expectancy split per playbook rule (§4.7) for the same filter. */
export const usePlaybookEdge = (query: AnalyticsQuery, enabled = true) =>
  useQuery({
    queryKey: ['playbookEdge', analyticsKey(query)],
    queryFn: () => api.getPlaybookEdge(query),
    enabled,
  });

/** Two-way cross-analysis matrix (`rowDimension × colDimension`). */
export const useCrossMatrix = (
  rowDimension: BreakdownDimension,
  colDimension: BreakdownDimension,
  query: AnalyticsQuery,
) =>
  useQuery({
    queryKey: ['crossMatrix', rowDimension, colDimension, analyticsKey(query)],
    queryFn: () => api.getCrossMatrix(rowDimension, colDimension, query),
    enabled: rowDimension !== colDimension,
  });

/** Individual closed trades for the interactive Trade Explorer scatter plot. */
export const useTradeScatter = (query: AnalyticsQuery) =>
  useQuery({
    queryKey: ['tradeScatter', analyticsKey(query)],
    queryFn: () => api.getTradeScatter(query),
  });

/** Rolling N-trade performance trends (win rate, expectancy, profit factor). */
export const useRollingTrends = (query: AnalyticsQuery, windowSize = 20) =>
  useQuery({
    queryKey: ['rollingTrends', windowSize, analyticsKey(query)],
    queryFn: () => api.getRollingTrends(query, windowSize),
  });

export const useAccounts = () => useQuery({ queryKey: ['accounts'], queryFn: api.listAccounts });

/** Every open position — the Settings → Reconcile worklist. */
export const useOpenTrades = () =>
  useQuery({ queryKey: ['openTrades'], queryFn: api.listOpenTrades });

/** Symbol-drift diagnosis for one stuck-open trade. Disabled until a trade is selected. */
export const useReconcileDiagnosis = (tradeId: string | null) =>
  useQuery({
    queryKey: ['reconcileDiagnosis', tradeId],
    queryFn: () => api.diagnoseReconcile(tradeId!),
    enabled: !!tradeId,
  });

/** Blast-radius preview for a purge. Disabled until both an account and cutoff are set. */
export const useReconcilePurgePreview = (accountId: string | null, fromUtc: string | null) =>
  useQuery({
    queryKey: ['reconcilePurgePreview', accountId, fromUtc],
    queryFn: () => api.reconcilePurgePreview(accountId!, fromUtc!),
    enabled: !!accountId && !!fromUtc,
  });

/** The live Cockpit session (or a past session by start date). Refetched on trade SSE events. */
export const useCockpitSession = (date?: string) =>
  useQuery({ queryKey: ['cockpitSession', date ?? 'current'], queryFn: () => api.getCockpitSession(date) });

/** Prior AI analyses for a scope (newest first). Disabled until a scopeKey is known. */
export const useAiAnalyses = (scopeType: AiScopeType, scopeKey: string, enabled = true) =>
  useQuery({
    queryKey: ['aiAnalyses', scopeType, scopeKey],
    queryFn: () => api.listAiAnalyses(scopeType, scopeKey),
    enabled: enabled && !!scopeKey,
  });

/** The active AI provider's selectable models (for the analyze model picker). */
export const useAiModels = (enabled = true) =>
  useQuery({ queryKey: ['aiModels'], queryFn: api.getAiModels, enabled, staleTime: 60 * 60_000 });

/** Persisted chat conversations for a scope (newest first, each with messages). */
export const useAiConversations = (scopeType: AiScopeType, scopeKey: string, enabled = true) =>
  useQuery({
    queryKey: ['aiConversations', scopeType, scopeKey],
    queryFn: () => api.getAiConversations(scopeType, scopeKey),
    enabled: enabled && !!scopeKey,
  });

/** Commission profiles (per-account, per-symbol rate tables) managed in Settings. */
export const useCommissionProfiles = () =>
  useQuery({ queryKey: ['commissionProfiles'], queryFn: api.listCommissionProfiles });

export const useInstruments = () =>
  useQuery({ queryKey: ['instruments'], queryFn: api.listInstruments });

/** Instruments present in the trade data — for the Trades-page symbol filter. */
export const useUsedInstruments = () =>
  useQuery({ queryKey: ['instruments', 'used'], queryFn: api.listUsedInstruments });

/** Market-data registry page — keeps the previous page visible while the next loads. */
export const useMarketDataFiles = (query: MarketDataFilesQuery) =>
  useQuery({
    queryKey: ['marketDataFiles', query],
    queryFn: () => api.listMarketDataFiles(query),
    placeholderData: (prev) => prev,
    // Poll while any row is still fetching (a re-fetch in progress) so the table
    // flips pending → ready on its own, no manual refresh.
    refetchInterval: (q) => {
      const data = q.state.data as MarketDataFilesPage | undefined;
      return data?.items.some((file) => file.status === 'pending') ? 2000 : false;
    },
  });

/**
 * Coverage summary for the Settings → Data "missing data" banner: trades with no
 * chart bars + the contract-days a re-sync would retry. Polls while any market-data
 * row is fetching so the count shrinks on its own as a re-sync completes.
 */
export const useMarketDataCoverage = (poll = false) =>
  useQuery({
    queryKey: ['marketDataCoverage'],
    queryFn: api.getMarketDataCoverage,
    // Only poll while something is still missing (e.g. a re-sync in flight) so the
    // banner clears itself; stop once coverage is complete.
    refetchInterval: (q) => {
      const data = q.state.data as MarketDataCoverageDto | undefined;
      return poll && (data?.uncoveredTrades ?? 0) > 0 ? 2500 : false;
    },
  });

/** Symbol aliases grouped by canonical contract (Settings → Instruments review panel). */
export const useSymbolGroups = () =>
  useQuery({ queryKey: ['symbols'], queryFn: api.listSymbolGroups });

/** Connected external market-data and trade-activity providers (Settings → Data). */
export const useDataProviders = () =>
  useQuery({
    queryKey: ['dataProviders'],
    queryFn: api.listDataProviders,
    refetchInterval: 15_000,
  });

/** All user tags (strategy + emotion) — managed in Settings, applied on the trade view. */
export const useTags = () => useQuery({ queryKey: ['tags'], queryFn: api.listTags });

/** User playbooks (setups + rules) — managed in Settings, assigned on the trade view (§4.7). */
export const usePlaybooks = (includeArchived = false) =>
  useQuery({ queryKey: ['playbooks', includeArchived], queryFn: () => api.listPlaybooks(includeArchived) });

/** Distinct `.twconfig` labels from order history, offered as setup-name seeds (§4.7). */
export const useTwconfigSuggestions = (enabled = true) =>
  useQuery({ queryKey: ['twconfigSuggestions'], queryFn: api.twconfigSuggestions, enabled });

/** Missed trades logged for one calendar day (§4.7). */
export const useMissedTrades = (date: string) =>
  useQuery({ queryKey: ['missedTrades', date], queryFn: () => api.listMissedTrades(date) });

/** The mental-readiness checklist — managed in Settings, ticked on the Calendar Day view. */
export const useReadinessChecks = () =>
  useQuery({ queryKey: ['readinessChecks'], queryFn: api.listReadinessChecks });

/** Health of the last economic-calendar sync (for the Settings panel). */
export const useEconCalendarStatus = () =>
  useQuery({ queryKey: ['econCalendarStatus'], queryFn: api.econCalendarStatus });

/** Upcoming high-impact economic releases (for the cockpit countdown). */
export const useUpcomingEconEvents = (limit = 10, highOnly = true, enabled = true) =>
  useQuery({
    queryKey: ['upcomingEconEvents', limit, highOnly],
    queryFn: () => api.upcomingEconEvents(limit, highOnly),
    enabled,
    // Keep the countdown fresh without hammering: re-fetch every 5 min.
    refetchInterval: 5 * 60 * 1000,
  });

/** Count + newest classified day-type (for the Settings panel). */
export const useDayTypeStatus = () =>
  useQuery({ queryKey: ['dayTypeStatus'], queryFn: api.dayTypeStatus });

/** Live broker/exchange connections managed in Settings → Data and Setup Wizard. */
export const useBrokerConnections = () =>
  useQuery({
    queryKey: ['brokerConnections'],
    queryFn: api.listBrokerConnections,
    refetchInterval: 15_000,
  });

/** Imports list — polls while any batch is still processing (SSE is the primary signal). */
export const useImports = () =>
  useQuery({
    queryKey: ['imports'],
    queryFn: api.listImports,
    refetchInterval: (query) => {
      const data = query.state.data as ImportBatchDto[] | undefined;
      const active = data?.some((b) => b.status === 'pending' || b.status === 'processing');
      return active ? 2000 : false;
    },
  });
