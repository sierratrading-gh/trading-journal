import type {
  AccountDto,
  BrokerConnectionDto,
  CreateBrokerConnectionDto,
  CreateManualTradeDto,
  CreateManualTradeResultDto,
  TestBrokerConnectionDraftDto,
  TestBrokerConnectionResultDto,
  UpdateBrokerConnectionDto,
  AiAnalysisDto,
  AiAnalyzeRequest,
  AiConversationDto,
  AiModelsDto,
  AiScopeType,
  AiStreamEvent,
  AiTagSuggestionDto,
  AnalyticsBreakdownDto,
  AnalyticsQuery,
  AnalyticsSummaryDto,
  BreakdownDimension,
  CrossMatrixDto,
  LocalLlmCheckDto,
  RollingTrendsResult,
  TradeScatterDto,
  BulkSetTradeRiskDto,
  BulkSetTradeRiskResultDto,
  BulkTradeTagsDto,
  CalendarDayDto,
  CalendarMonthDto,
  CockpitSessionDto,
  EconEventDto,
  EconCalendarSyncStatusDto,
  CommissionProfileDto,
  CommissionRateDto,
  CreateReadinessCheckDto,
  DayPlanDto,
  UpsertDayPlanDto,
  ManualCooldownDto,
  SessionReviewDto,
  UpsertSessionReviewDto,
  WeeklyReviewDto,
  UpsertWeeklyReviewDto,
  LeakDto,
  LeakSuggestionDto,
  CreateLeakDto,
  UpdateLeakDto,
  IfThenPlanDto,
  CreateIfThenPlanDto,
  UpdateIfThenPlanDto,
  ExceptionNoteDto,
  SaveExceptionDto,
  CreateTagDto,
  DayNoteDto,
  DayPeriod,
  ReadinessCheckDto,
  ReconcileDiagnosisDto,
  ReconcilePurgePreviewDto,
  ReconcileRequest,
  ImportAccountsDto,
  ImportBatchDto,
  ImportPreviewDto,
  ImportTemplate,
  IngestKeyRevealDto,
  CreateInstrumentDto,
  InstrumentDto,
  UpdateInstrumentDto,
  MarketDataCoverageDto,
  MarketDataFilesPage,
  MarketDataFilesQuery,
  MissingSetupTradeDto,
  ConnectedProviderDto,
  SetTradeRiskDto,
  SettingsDto,
  SymbolAliasDto,
  SymbolGroupsDto,
  TagDto,
  PlaybookDto,
  PlaybookEdgeAnalysis,
  MissedTradeDto,
  CreateMissedTradeDto,
  UpdateMissedTradeDto,
  TradePlaybookDto,
  CreatePlaybookDto,
  UpdatePlaybookDto,
  CreatePlaybookRuleDto,
  UpdatePlaybookRuleDto,
  SetTradePlaybookDto,
  TwconfigSuggestionDto,
  TradeDetailDto,
  TradeListItemDto,
  TradePlanning,
  TradeConfidence,
  TradeNoteDto,
  TradeScreenshotDto,
  TradesQuery,
  TranscriptionResultDto,
  TranslatableMessage,
  UpdateAccountCockpitDto,
  UpdateCommissionProfileDto,
  UpdateReadinessCheckDto,
  UpdateSettingsDto,
  UpdateTagDto,
} from '@trading-journal/shared';

/** Bytes of the file head sent for preview — enough for the header + sample rows. */
const PREVIEW_BYTES = 128 * 1024;

const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';

/** A failed API call, carrying the backend's translatable error payload. */
export class ApiRequestError extends Error {
  constructor(
    public readonly payload: TranslatableMessage,
    public readonly status: number,
  ) {
    super(payload.code);
    this.name = 'ApiRequestError';
  }
}

async function toError(res: Response): Promise<ApiRequestError> {
  let payload: TranslatableMessage = { code: 'error.internal', data: {} };
  try {
    const body = (await res.json()) as { error?: TranslatableMessage };
    if (body?.error) payload = { code: body.error.code, data: body.error.data ?? {} };
  } catch {
    // non-JSON error body
  }
  return new ApiRequestError(payload, res.status);
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    ...init,
    headers: {
      // Only declare a JSON body when one is actually sent — Fastify rejects an
      // empty body when Content-Type is application/json (e.g. bodyless DELETEs).
      ...(init?.body != null ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Serialize a flat query object (primitive values) to a `?a=1&b=2` string. */
function qs(query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Serialize a {@link TradesQuery}, collapsing `accountIds` into the `accounts` param. */
function tradesQs(query: TradesQuery): string {
  const params = new URLSearchParams();
  if (query.accountIds?.length) params.set('accounts', query.accountIds.join(','));
  else if (query.accountId) params.set('accounts', query.accountId);
  if (query.symbolRoot) params.set('symbolRoot', query.symbolRoot);
  if (query.contractSymbol) params.set('contractSymbol', query.contractSymbol);
  if (query.confidence?.length) params.set('confidence', query.confidence.join(','));
  if (query.strategyTagIds?.length) params.set('strategyTagIds', query.strategyTagIds.join(','));
  if (query.missingStrategyTag) params.set('missingStrategyTag', '1');
  if (query.dateField) params.set('dateField', query.dateField);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.sortBy) params.set('sortBy', query.sortBy);
  if (query.sortDir) params.set('sortDir', query.sortDir);
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Build the shared analytics query params (accounts collapsed; net omitted unless gross). */
function analyticsParams(query: AnalyticsQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.accountIds?.length) params.set('accounts', query.accountIds.join(','));
  if (query.symbolRoot) params.set('symbolRoot', query.symbolRoot);
  if (query.contractSymbol) params.set('contractSymbol', query.contractSymbol);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.net === false) params.set('net', '0');
  if (query.unit === 'decision') params.set('unit', 'decision');
  if (query.denom && query.denom !== 'currency') params.set('denom', query.denom);
  if (query.playbookIds?.length) params.set('playbookIds', query.playbookIds.join(','));
  if (query.strategyTagIds?.length) params.set('strategyTagIds', query.strategyTagIds.join(','));
  if (query.emotionTagIds?.length) params.set('emotionTagIds', query.emotionTagIds.join(','));
  if (query.directions?.length) params.set('directions', query.directions.join(','));
  if (query.sessions?.length) params.set('sessions', query.sessions.join(','));
  if (query.hours?.length) params.set('hours', query.hours.join(','));
  if (query.daysOfWeek?.length) params.set('daysOfWeek', query.daysOfWeek.join(','));
  if (query.plannings?.length) params.set('plannings', query.plannings.join(','));
  if (query.confidences?.length) params.set('confidences', query.confidences.join(','));
  if (query.exitTypes?.length) params.set('exitTypes', query.exitTypes.join(','));
  if (query.dayTypes?.length) params.set('dayTypes', query.dayTypes.join(','));
  if (query.econDays?.length) params.set('econDays', query.econDays.join(','));
  if (query.durationBuckets?.length) params.set('durationBuckets', query.durationBuckets.join(','));
  return params;
}

/** Build a `?from=&to=` query string (empty when neither is set) for windowed endpoints. */
function windowQs(from?: string, to?: string): string {
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const q = params.toString();
  return q ? `?${q}` : '';
}

export const api = {
  getSettings: () => request<SettingsDto>('/settings'),
  getIngestKey: () => request<IngestKeyRevealDto>('/settings/ingest-key'),
  updateSettings: (body: UpdateSettingsDto) =>
    request<SettingsDto>('/settings', { method: 'PATCH', body: JSON.stringify(body) }),

  listTrades: (query: TradesQuery) => request<TradeListItemDto[]>(`/trades${tradesQs(query)}`),
  // Decision grouping overrides (copy-fleet corrections): manual merge / split / reset.
  mergeDecisions: (tradeIds: string[]) =>
    request<{ decisionId: string }>('/decisions/merge', { method: 'POST', body: JSON.stringify({ tradeIds }) }),
  splitDecision: (id: string) =>
    request<{ trades: number }>(`/decisions/${id}/split`, { method: 'POST' }),
  resetDecision: (id: string) =>
    request<{ trades: number }>(`/decisions/${id}/reset`, { method: 'POST' }),
  getTrade: (id: string) => request<TradeDetailDto>(`/trades/${id}`),
  setTradeTags: (tradeId: string, tagIds: string[]) =>
    request<TagDto[]>(`/trades/${tradeId}/tags`, { method: 'PUT', body: JSON.stringify({ tagIds }) }),
  /** Set/clear the manual initial stop/target (R-multiple layer); returns the refreshed detail. */
  setTradeRisk: (tradeId: string, body: SetTradeRiskDto) =>
    request<TradeDetailDto>(`/trades/${tradeId}/risk`, { method: 'PATCH', body: JSON.stringify(body) }),
  /** Assign (or clear) a trade's playbook + set its per-rule checks. */
  setTradePlaybook: (tradeId: string, body: SetTradePlaybookDto) =>
    request<TradePlaybookDto | null>(`/trades/${tradeId}/playbook`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  /** Set (or clear, with null) the planned/unplanned judgement on a trade. */
  setTradePlanning: (tradeId: string, planning: TradePlanning | null) =>
    request<{ ok: true }>(`/trades/${tradeId}/planning`, {
      method: 'PUT',
      body: JSON.stringify({ planning }),
    }),
  /** Set (or clear, with null) the conviction-at-entry rating (1–5) on a trade. */
  setTradeConfidence: (tradeId: string, confidence: TradeConfidence | null) =>
    request<{ ok: true }>(`/trades/${tradeId}/confidence`, {
      method: 'PUT',
      body: JSON.stringify({ confidence }),
    }),
  /** Which of these trades still lack a confidence rating (decision-aware) — the 10s reminder check. */
  getUnratedTrades: (ids: string[]) =>
    request<{ unratedIds: string[] }>(`/trades/unrated?ids=${encodeURIComponent(ids.join(','))}`),
  /** Closed trades among `ids` lacking a Strategy tag (decision-aware) — Mandatory Setups banner. */
  getMissingSetupTrades: (ids: string[]) =>
    request<{ trades: MissingSetupTradeDto[] }>(`/trades/missing-setup?ids=${encodeURIComponent(ids.join(','))}`),
  /** Bulk-apply fixed or scaled bracket SL/TP across selected trades. */
  bulkSetTradeRisk: (body: BulkSetTradeRiskDto) =>
    request<BulkSetTradeRiskResultDto>('/trades/bulk-risk', { method: 'PATCH', body: JSON.stringify(body) }),
  /** Bulk-assign a Strategy tag across selected trades (cascading across decision peers). */
  bulkSetStrategyTag: (body: BulkTradeTagsDto) =>
    request<{ updatedCount: number }>('/trades/bulk-tags', { method: 'PATCH', body: JSON.stringify(body) }),
  /** Recompute in-trade and post-exit excursions across all closed trades. */
  recomputeExcursions: () =>
    request<{ count: number }>('/trades/recompute-excursions', { method: 'POST' }),

  /** Toggle a trade as its session day's best trade (SMB ritual). */
  setBestTradeOfDay: (tradeId: string, best: boolean) =>
    request<{ bestOfDay: boolean }>(`/cockpit/trades/${tradeId}/best-of-day`, {
      method: 'PUT',
      body: JSON.stringify({ best }),
    }),

  // Trade reconciliation (Settings → Reconcile): fix stuck-open trades.
  listOpenTrades: () => request<TradeListItemDto[]>('/reconcile/open'),
  diagnoseReconcile: (tradeId: string) => request<ReconcileDiagnosisDto>(`/reconcile/${tradeId}`),
  reconcileTrade: (tradeId: string, body: ReconcileRequest) =>
    request<{ message: TranslatableMessage }>(`/reconcile/${tradeId}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  reconcilePurgePreview: (accountId: string, fromUtc: string) =>
    request<ReconcilePurgePreviewDto>(
      `/reconcile/purge-preview?accountId=${encodeURIComponent(accountId)}&fromUtc=${encodeURIComponent(fromUtc)}`,
    ),
  reconcilePurge: (accountId: string, fromUtc: string) =>
    request<{ message: TranslatableMessage }>('/reconcile/purge', {
      method: 'POST',
      body: JSON.stringify({ accountId, fromUtc }),
    }),

  // Tags (strategy / emotion) managed in Settings.
  listTags: () => request<TagDto[]>('/tags'),
  createTag: (body: CreateTagDto) => request<TagDto>('/tags', { method: 'POST', body: JSON.stringify(body) }),
  updateTag: (id: string, body: UpdateTagDto) =>
    request<TagDto>(`/tags/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTag: (id: string) => request<{ ok: true }>(`/tags/${id}`, { method: 'DELETE' }),

  // Playbooks (setups + rules) managed in Settings.
  listPlaybooks: (includeArchived = false) =>
    request<PlaybookDto[]>(`/playbooks${includeArchived ? '?includeArchived=true' : ''}`),
  twconfigSuggestions: () => request<TwconfigSuggestionDto[]>('/playbooks/twconfig-suggestions'),
  createPlaybook: (body: CreatePlaybookDto) =>
    request<PlaybookDto>('/playbooks', { method: 'POST', body: JSON.stringify(body) }),
  updatePlaybook: (id: string, body: UpdatePlaybookDto) =>
    request<PlaybookDto>(`/playbooks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deletePlaybook: (id: string) => request<{ ok: true }>(`/playbooks/${id}`, { method: 'DELETE' }),
  addPlaybookRule: (playbookId: string, body: CreatePlaybookRuleDto) =>
    request<PlaybookDto>(`/playbooks/${playbookId}/rules`, { method: 'POST', body: JSON.stringify(body) }),
  updatePlaybookRule: (playbookId: string, ruleId: string, body: UpdatePlaybookRuleDto) =>
    request<PlaybookDto>(`/playbooks/${playbookId}/rules/${ruleId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deletePlaybookRule: (playbookId: string, ruleId: string) =>
    request<PlaybookDto>(`/playbooks/${playbookId}/rules/${ruleId}`, { method: 'DELETE' }),

  // Missed-trade quick log.
  listMissedTrades: (date?: string) =>
    request<MissedTradeDto[]>(`/missed-trades${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  createMissedTrade: (body: CreateMissedTradeDto) =>
    request<MissedTradeDto>('/missed-trades', { method: 'POST', body: JSON.stringify(body) }),
  updateMissedTrade: (id: string, body: UpdateMissedTradeDto) =>
    request<MissedTradeDto>(`/missed-trades/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMissedTrade: (id: string) => request<{ ok: true }>(`/missed-trades/${id}`, { method: 'DELETE' }),
  scoreMissedTrade: (id: string) => request<MissedTradeDto>(`/missed-trades/${id}/score`, { method: 'POST' }),

  // Mental readiness gate: the user's go/no-go checklist, managed in Settings.
  listReadinessChecks: () => request<ReadinessCheckDto[]>('/readiness/checks'),
  createReadinessCheck: (body: CreateReadinessCheckDto) =>
    request<ReadinessCheckDto>('/readiness/checks', { method: 'POST', body: JSON.stringify(body) }),
  updateReadinessCheck: (id: string, body: UpdateReadinessCheckDto) =>
    request<ReadinessCheckDto>(`/readiness/checks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteReadinessCheck: (id: string) =>
    request<{ ok: true }>(`/readiness/checks/${id}`, { method: 'DELETE' }),

  // Trade annotations: timestamped notes + uploaded screenshots.
  listNotes: (tradeId: string) => request<TradeNoteDto[]>(`/trades/${tradeId}/notes`),
  addNote: (tradeId: string, body: string) =>
    request<TradeNoteDto>(`/trades/${tradeId}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
  updateNote: (tradeId: string, noteId: string, body: string) =>
    request<TradeNoteDto>(`/trades/${tradeId}/notes/${noteId}`, { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteNote: (tradeId: string, noteId: string) =>
    request<{ ok: true }>(`/trades/${tradeId}/notes/${noteId}`, { method: 'DELETE' }),
  /** Absolute URL to fetch a screenshot's image bytes (for <img src>). */
  screenshotUrl: (tradeId: string, id: string) => `${BASE}/api/trades/${tradeId}/screenshots/${id}/file`,
  uploadScreenshot: async (tradeId: string, file: File, caption?: string): Promise<TradeScreenshotDto> => {
    const form = new FormData();
    form.append('file', file, file.name);
    if (caption) form.append('caption', caption);
    const res = await fetch(`${BASE}/api/trades/${tradeId}/screenshots`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as TradeScreenshotDto;
  },
  updateScreenshotCaption: (tradeId: string, id: string, caption: string | null) =>
    request<TradeScreenshotDto>(`/trades/${tradeId}/screenshots/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ caption }),
    }),
  deleteScreenshot: (tradeId: string, id: string) =>
    request<{ ok: true }>(`/trades/${tradeId}/screenshots/${id}`, { method: 'DELETE' }),

  getCalendarMonth: (month: string, accountIds: string[], weekStart: 0 | 1) => {
    const params = new URLSearchParams({ month });
    if (accountIds.length) params.set('accounts', accountIds.join(','));
    if (weekStart) params.set('weekStart', String(weekStart));
    return request<CalendarMonthDto>(`/calendar/month?${params.toString()}`);
  },
  getCalendarDay: (date: string, accountIds: string[]) => {
    const params = new URLSearchParams({ date });
    if (accountIds.length) params.set('accounts', accountIds.join(','));
    return request<CalendarDayDto>(`/calendar/day?${params.toString()}`);
  },
  /** Replace the emotion tags logged for one period of a calendar day. */
  setDayEmotions: (date: string, period: DayPeriod, tagIds: string[]) =>
    request<TagDto[]>(`/calendar/day/${date}/emotions/${period}`, {
      method: 'PUT',
      body: JSON.stringify({ tagIds }),
    }),
  /** Replace the readiness-gate checks marked done for a calendar day. Returns the checked ids. */
  setDayReadiness: (date: string, checkIds: string[]) =>
    request<string[]>(`/calendar/day/${date}/readiness`, {
      method: 'PUT',
      body: JSON.stringify({ checkIds }),
    }),

  // Cockpit: the live-session payload + day-plan upsert + per-trade review state.
  getCockpitSession: (date?: string) =>
    request<CockpitSessionDto>(`/cockpit/session${date ? `?date=${date}` : ''}`),
  upsertDayPlan: (date: string, body: UpsertDayPlanDto) =>
    request<DayPlanDto>(`/cockpit/plan/${date}`, { method: 'PUT', body: JSON.stringify(body) }),
  setTradeReviewed: (tradeId: string, reviewed: boolean) =>
    request<{ ok: true }>(`/cockpit/trades/${tradeId}/reviewed`, {
      method: 'PUT',
      body: JSON.stringify({ reviewed }),
    }),
  acknowledgeAlert: (id: string) =>
    request<{ ok: true }>(`/cockpit/alerts/${id}/ack`, { method: 'PUT' }),
  acknowledgeAlerts: (ids: string[]) =>
    request<{ ok: true }>('/cockpit/alerts/ack', { method: 'PUT', body: JSON.stringify({ ids }) }),
  /** Start (or replace) the manual cooldown timer. */
  startCooldown: (seconds: number) =>
    request<ManualCooldownDto>('/cockpit/cooldown', { method: 'PUT', body: JSON.stringify({ seconds }) }),
  /** Stop the manual cooldown timer. */
  stopCooldown: () => request<{ ok: true }>('/cockpit/cooldown', { method: 'DELETE' }),
  /** Partial create/update of the end-of-day session review (close-session wizard). */
  upsertSessionReview: (date: string, body: UpsertSessionReviewDto) =>
    request<SessionReviewDto>(`/cockpit/review/${date}`, { method: 'PUT', body: JSON.stringify(body) }),
  /** Close the session (the deliberate end-of-day sign-off) or reopen it for edits. */
  setSessionClosed: (date: string, closed: boolean) =>
    request<SessionReviewDto>(`/cockpit/review/${date}/${closed ? 'close' : 'reopen'}`, { method: 'POST' }),
  /** Replace the session day's label-tag set (session-type tags only). */
  setSessionTags: (date: string, tagIds: string[]) =>
    request<TagDto[]>(`/cockpit/review/${date}/tags`, { method: 'PUT', body: JSON.stringify({ tagIds }) }),

  // Weekly review ritual: computed WoW deltas + stored focus/grade/notes for a week.
  getWeeklyReview: (week?: string) =>
    request<WeeklyReviewDto>(`/cockpit/weekly${week ? `?week=${week}` : ''}`),
  upsertWeeklyReview: (week: string, body: UpsertWeeklyReviewDto) =>
    request<WeeklyReviewDto>(`/cockpit/weekly/${week}`, { method: 'PUT', body: JSON.stringify(body) }),
  setWeeklyClosed: (week: string, closed: boolean) =>
    request<WeeklyReviewDto>(`/cockpit/weekly/${week}/${closed ? 'close' : 'reopen'}`, { method: 'POST' }),

  // Leak register: recurring mistakes as first-class objects with an auto-computed cost.
  getLeaks: (from?: string, to?: string) => request<LeakDto[]>(`/leaks${windowQs(from, to)}`),
  getLeakSuggestions: (from?: string, to?: string) =>
    request<LeakSuggestionDto[]>(`/leaks/suggestions${windowQs(from, to)}`),
  createLeak: (body: CreateLeakDto) => request<LeakDto>('/leaks', { method: 'POST', body: JSON.stringify(body) }),
  updateLeak: (id: string, body: UpdateLeakDto) =>
    request<LeakDto>(`/leaks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLeak: (id: string) => request<{ ok: true }>(`/leaks/${id}`, { method: 'DELETE' }),

  // If-then implementation intentions: standing {trigger → response} rules.
  getIfThens: () => request<IfThenPlanDto[]>('/cockpit/ifthen'),
  createIfThen: (body: CreateIfThenPlanDto) =>
    request<IfThenPlanDto>('/cockpit/ifthen', { method: 'POST', body: JSON.stringify(body) }),
  updateIfThen: (id: string, body: UpdateIfThenPlanDto) =>
    request<IfThenPlanDto>(`/cockpit/ifthen/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteIfThen: (id: string) => request<{ ok: true }>(`/cockpit/ifthen/${id}`, { method: 'DELETE' }),

  // Exception journaling: capture what worked, read the best-practices checklist.
  saveException: (body: SaveExceptionDto) =>
    request<ExceptionNoteDto>('/cockpit/exception', { method: 'POST', body: JSON.stringify(body) }),
  getBestPractices: () => request<ExceptionNoteDto[]>('/cockpit/best-practices'),

  // Day notes: a per-day journal log (shared across accounts), independent of trades.
  addDayNote: (date: string, body: string) =>
    request<DayNoteDto>(`/calendar/day/${date}/notes`, { method: 'POST', body: JSON.stringify({ body }) }),
  updateDayNote: (date: string, noteId: string, body: string) =>
    request<DayNoteDto>(`/calendar/day/${date}/notes/${noteId}`, { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteDayNote: (date: string, noteId: string) =>
    request<{ ok: true }>(`/calendar/day/${date}/notes/${noteId}`, { method: 'DELETE' }),

  /** Transcribe a recorded voice note to text (the audio is never stored server-side). */
  transcribeAudio: async (blob: Blob, filename: string): Promise<TranscriptionResultDto> => {
    const form = new FormData();
    form.append('file', blob, filename);
    // Let the browser set the multipart boundary — no Content-Type header here.
    const res = await fetch(`${BASE}/api/transcribe`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as TranscriptionResultDto;
  },

  /** AI-proposed tags + setup for one trade (propose-and-confirm; nothing is applied server-side). */
  suggestTradeTags: (tradeId: string) =>
    request<AiTagSuggestionDto>('/ai/suggest-tags', { method: 'POST', body: JSON.stringify({ tradeId }) }),

  /** Synthesize markdown text to speech (local Kokoro-82M); returns the audio blob to play. */
  synthesizeTts: async (text: string): Promise<Blob> => {
    const res = await fetch(`${BASE}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw await toError(res);
    return await res.blob();
  },

  // Reports/analytics: scorecard + equity/drawdown + distribution, and per-dimension breakdowns.
  getAnalyticsSummary: (query: AnalyticsQuery) => {
    const p = analyticsParams(query).toString();
    return request<AnalyticsSummaryDto>(`/analytics/summary${p ? `?${p}` : ''}`);
  },
  getAnalyticsBreakdown: (
    dimension: BreakdownDimension,
    query: AnalyticsQuery,
    secondaryDimension?: BreakdownDimension | null,
  ) => {
    const params = analyticsParams(query);
    params.set('dimension', dimension);
    if (secondaryDimension && secondaryDimension !== dimension) {
      params.set('secondaryDimension', secondaryDimension);
    }
    return request<AnalyticsBreakdownDto>(`/analytics/breakdown?${params.toString()}`);
  },
  getPlaybookEdge: (query: AnalyticsQuery) => {
    const p = analyticsParams(query).toString();
    return request<PlaybookEdgeAnalysis>(`/analytics/playbook-edge${p ? `?${p}` : ''}`);
  },
  getCrossMatrix: (
    rowDimension: BreakdownDimension,
    colDimension: BreakdownDimension,
    query: AnalyticsQuery,
  ) => {
    const params = analyticsParams(query);
    params.set('rowDimension', rowDimension);
    params.set('colDimension', colDimension);
    return request<CrossMatrixDto>(`/analytics/cross-matrix?${params.toString()}`);
  },
  getTradeScatter: (query: AnalyticsQuery) => {
    const p = analyticsParams(query).toString();
    return request<TradeScatterDto>(`/analytics/scatter${p ? `?${p}` : ''}`);
  },
  getRollingTrends: (query: AnalyticsQuery, windowSize = 20) => {
    const params = analyticsParams(query);
    params.set('window', String(windowSize));
    return request<RollingTrendsResult>(`/analytics/rolling-trends?${params.toString()}`);
  },

  listImports: () => request<ImportBatchDto[]>('/imports'),
  deleteImport: (id: string) =>
    request<{ message: TranslatableMessage }>(`/imports/${id}`, { method: 'DELETE' }),
  deleteAllImports: () =>
    request<{ message: TranslatableMessage }>('/imports', { method: 'DELETE' }),
  /** Absolute URL to download a batch's archived original upload (record-keeping). */
  importFileUrl: (id: string) => `${BASE}/api/imports/${id}/file`,
  /** Parse a dropped file's head and return a suggested mapping + live preview (uncommitted). */
  previewImport: async (file: File, template?: ImportTemplate): Promise<ImportPreviewDto> => {
    const form = new FormData();
    form.append('file', file.slice(0, PREVIEW_BYTES), file.name);
    if (template) form.append('template', JSON.stringify(template));
    const res = await fetch(`${BASE}/api/imports/preview`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as ImportPreviewDto;
  },
  /** Scan the whole file for its distinct accounts (full upload — not the 128 KB preview slice). */
  previewAccounts: async (file: File, template?: ImportTemplate): Promise<ImportAccountsDto> => {
    const form = new FormData();
    form.append('file', file, file.name);
    if (template) form.append('template', JSON.stringify(template));
    const res = await fetch(`${BASE}/api/imports/accounts`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as ImportAccountsDto;
  },
  uploadImport: async (
    file: File,
    template?: ImportTemplate,
    accounts?: string[],
  ): Promise<ImportBatchDto> => {
    const form = new FormData();
    form.append('file', file);
    if (template) form.append('template', JSON.stringify(template));
    // Undefined accounts = import all; an explicit list imports only those.
    if (accounts) form.append('accounts', JSON.stringify(accounts));
    // Let the browser set the multipart boundary — no Content-Type header here.
    const res = await fetch(`${BASE}/api/imports`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as ImportBatchDto;
  },

  listSymbolGroups: () => request<SymbolGroupsDto>('/symbols'),
  remapSymbol: (rawSymbol: string, canonicalSymbol: string) =>
    request<{ message: TranslatableMessage; alias: SymbolAliasDto }>(
      `/symbols/${encodeURIComponent(rawSymbol)}`,
      { method: 'PATCH', body: JSON.stringify({ canonicalSymbol }) },
    ),

  listDataProviders: () => request<ConnectedProviderDto[]>('/market-data/providers'),

  listAccounts: () => request<AccountDto[]>('/accounts'),
  /** Update one account's Cockpit config (daily loss stop + alert mute); returns the refreshed list. */
  updateAccountCockpit: (id: string, body: UpdateAccountCockpitDto) =>
    request<AccountDto[]>(`/accounts/${id}/cockpit`, { method: 'PATCH', body: JSON.stringify(body) }),
  removeAccountData: (id: string) =>
    request<{ message: TranslatableMessage }>(`/accounts/${id}/data`, { method: 'DELETE' }),
  removeAllAccountData: () =>
    request<{ message: TranslatableMessage }>('/accounts/data', { method: 'DELETE' }),

  // Commission profiles (per-account, per-symbol rates) managed in Settings.
  listCommissionProfiles: () => request<CommissionProfileDto[]>('/commissions/profiles'),
  createCommissionProfile: (name: string) =>
    request<CommissionProfileDto>('/commissions/profiles', { method: 'POST', body: JSON.stringify({ name }) }),
  updateCommissionProfile: (id: string, body: UpdateCommissionProfileDto) =>
    request<CommissionProfileDto>(`/commissions/profiles/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCommissionProfile: (id: string) =>
    request<{ ok: true }>(`/commissions/profiles/${id}`, { method: 'DELETE' }),
  setCommissionRates: (id: string, rates: CommissionRateDto[]) =>
    request<CommissionProfileDto>(`/commissions/profiles/${id}/rates`, {
      method: 'PUT',
      body: JSON.stringify({ rates }),
    }),
  /** Attach an account to a profile, or pass null to clear it (→ gross-only). */
  assignCommissionProfile: (accountId: string, profileId: string | null) =>
    request<{ ok: true }>(`/commissions/accounts/${accountId}`, {
      method: 'PUT',
      body: JSON.stringify({ profileId }),
    }),

  listInstruments: () => request<InstrumentDto[]>('/instruments'),
  /** Only instruments present in the trade data (Trades-page symbol filter). */
  listUsedInstruments: () => request<InstrumentDto[]>('/instruments/used'),
  createInstrument: (body: CreateInstrumentDto) =>
    request<InstrumentDto>('/instruments', { method: 'POST', body: JSON.stringify(body) }),
  updateInstrument: (root: string, body: UpdateInstrumentDto) =>
    request<InstrumentDto>(`/instruments/${encodeURIComponent(root)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteInstrument: (root: string) =>
    request<{ ok: true }>(`/instruments/${encodeURIComponent(root)}`, { method: 'DELETE' }),

  listMarketDataFiles: (query: MarketDataFilesQuery) =>
    request<MarketDataFilesPage>(`/market-data/files${qs(query)}`),
  deleteMarketDataFile: (id: string) =>
    request<{ message: TranslatableMessage }>(`/market-data/files/${id}`, { method: 'DELETE' }),
  deleteAllMarketDataFiles: () =>
    request<{ message: TranslatableMessage }>('/market-data/files', { method: 'DELETE' }),
  refetchMarketDataFile: (id: string) =>
    request<{ message: TranslatableMessage }>(`/market-data/files/${id}/refetch`, { method: 'POST' }),
  refetchAllMarketData: () =>
    request<{ message: TranslatableMessage }>('/market-data/files/refetch', { method: 'POST' }),
  getMarketDataCoverage: () => request<MarketDataCoverageDto>('/market-data/files/coverage'),
  syncMissingMarketData: () =>
    request<{ message: TranslatableMessage }>('/market-data/files/sync-missing', { method: 'POST' }),

  // Economic calendar (§4.3): status, manual sync, upcoming releases, and a day range.
  econCalendarStatus: () => request<EconCalendarSyncStatusDto>('/econ-calendar/status'),
  syncEconCalendar: () => request<EconCalendarSyncStatusDto>('/econ-calendar/sync', { method: 'POST' }),
  upcomingEconEvents: (limit = 10, highOnly = true) =>
    request<EconEventDto[]>(`/econ-calendar/upcoming?limit=${limit}${highOnly ? '' : '&all=1'}`),
  econEventsForRange: (from: string, to: string) =>
    request<EconEventDto[]>(`/econ-calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  // Day-type classification (§4.3 half 2): count/latest + a manual backfill.
  dayTypeStatus: () => request<{ count: number; latestDate: string | null }>('/day-type/status'),
  backfillDayTypes: () => request<{ computed: number; skipped: number }>('/day-type/backfill', { method: 'POST' }),

  // AI analysis: run (or return the latest cached) analysis for a scope; list history.
  getAiModels: () => request<AiModelsDto>('/ai/models'),
  analyzeAi: (body: AiAnalyzeRequest) =>
    request<AiAnalysisDto>('/ai/analyze', { method: 'POST', body: JSON.stringify(body) }),
  listAiAnalyses: (scopeType: AiScopeType, scopeKey: string) =>
    request<AiAnalysisDto[]>(`/ai/analyses?${new URLSearchParams({ scopeType, scopeKey }).toString()}`),
  getAiConversations: (scopeType: AiScopeType, scopeKey: string) =>
    request<AiConversationDto[]>(`/ai/conversations?${new URLSearchParams({ scopeType, scopeKey }).toString()}`),
  checkLocalLlm: (baseUrl?: string) => {
    const q = baseUrl ? `?${new URLSearchParams({ baseUrl }).toString()}` : '';
    return request<LocalLlmCheckDto>(`/ai/local/check${q}`);
  },

  // --- Broker Connections (live trade-activity sync) -------------------------
  createManualTrade: (body: CreateManualTradeDto) =>
    request<CreateManualTradeResultDto>('/trades/manual', { method: 'POST', body: JSON.stringify(body) }),
  uploadMarketDataCsv: async (
    file: File,
    opts: { contractSymbol: string; resolution: '1s' | '5s' | '1m'; sourceTimezone: string; force: boolean },
  ): Promise<{
    contractSymbol: string;
    resolution: string;
    totalBars: number;
    skippedRows: number;
    tradingDays: string[];
  }> => {
    const form = new FormData();
    form.append('file', file);
    form.append('contractSymbol', opts.contractSymbol);
    form.append('resolution', opts.resolution);
    form.append('sourceTimezone', opts.sourceTimezone);
    form.append('force', String(opts.force));
    const res = await fetch(`${BASE}/api/market-data/upload-csv`, { method: 'POST', body: form });
    if (!res.ok) throw await toError(res);
    return (await res.json()) as {
      contractSymbol: string;
      resolution: string;
      totalBars: number;
      skippedRows: number;
      tradingDays: string[];
    };
  },
  listBrokerConnections: () => request<BrokerConnectionDto[]>('/brokers/connections'),
  createBrokerConnection: (body: CreateBrokerConnectionDto) =>
    request<BrokerConnectionDto>('/brokers/connections', { method: 'POST', body: JSON.stringify(body) }),
  updateBrokerConnection: (id: string, body: UpdateBrokerConnectionDto) =>
    request<BrokerConnectionDto>(`/brokers/connections/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteBrokerConnection: (id: string) =>
    request<void>(`/brokers/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testBrokerConnection: (id: string) =>
    request<TestBrokerConnectionResultDto>(`/brokers/connections/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),
  testBrokerConnectionDraft: (body: TestBrokerConnectionDraftDto) =>
    request<TestBrokerConnectionResultDto>('/brokers/connections/test-draft', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};

/** URL of the SSE stream (relative → flows through the dev proxy). */
export const eventsUrl = `${BASE}/api/events`;

/**
 * POST to a streaming AI endpoint and invoke `onEvent` for each server-sent
 * `data:` event (delta / done / error). Used for analysis + chat (POST bodies, so
 * `fetch` + a stream reader rather than `EventSource`).
 */
export async function streamAi(
  path: string,
  body: unknown,
  onEvent: (ev: AiStreamEvent) => void,
): Promise<void> {
  const res = await fetch(`${BASE}/api${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) throw await toError(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!dataLine) continue;
      try {
        onEvent(JSON.parse(dataLine.slice(5).trim()) as AiStreamEvent);
      } catch {
        // ignore malformed frame
      }
    }
  }
}
