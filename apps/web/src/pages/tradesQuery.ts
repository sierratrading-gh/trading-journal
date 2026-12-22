import { CONFIDENCE_LEVELS, CONFIDENCE_UNRATED, type ConfidenceFilterValue, type TradesQuery } from '@trading-journal/shared';

/** A column the trades list can be sorted by (matches the server's allow-list). */
export type SortKey = NonNullable<TradesQuery['sortBy']>;

/** Defaults the API also falls back to — so omitting them from the URL is lossless. */
const DEFAULT_SORT: SortKey = 'openedAtUtc';
const DEFAULT_DIR: 'asc' | 'desc' = 'desc';

/**
 * The URL sentinel for an *explicit* empty account selection ("None"). Distinct from
 * an absent `accounts` param, which means "all accounts" (the default). An empty
 * `accountIds` array on the query carries this intent; the page short-circuits it to
 * "no results" without a server round-trip.
 */
export const ACCOUNTS_NONE = 'none';

/**
 * Parse the account filter: `accounts=a,b,c` (preferred, multi), the explicit
 * `accounts=none` sentinel (→ `[]`, show nothing), or the legacy single `account=a`.
 * The ids are **sorted** so the resulting `TradesQuery` — and therefore the React
 * Query key `['trades', query]` — is identical regardless of selection order. That
 * stability is what lets the detail page reuse the exact cached list (from the trades
 * page or the calendar day view) for prev/next.
 */
function parseAccountIds(params: URLSearchParams): string[] | undefined {
  const multi = params.get('accounts');
  if (multi === ACCOUNTS_NONE) return []; // explicit "none" — show no results
  if (multi) {
    const ids = multi.split(',').map((s) => s.trim()).filter(Boolean);
    return ids.length ? [...ids].sort() : undefined;
  }
  const single = params.get('account');
  return single ? [single] : undefined;
}

/** Canonical filter order: 5 → 1, then unrated. Keeps the query key selection-order-independent. */
const CONFIDENCE_FILTER_ORDER: ConfidenceFilterValue[] = [...[...CONFIDENCE_LEVELS].reverse(), CONFIDENCE_UNRATED];

/** Deduplicate and sort confidence filter values into canonical order. */
export function sortConfidence(values: readonly ConfidenceFilterValue[]): ConfidenceFilterValue[] {
  const set = new Set(values);
  return CONFIDENCE_FILTER_ORDER.filter((v) => set.has(v));
}

/** Parse `conf=5,4,unrated` (unknown tokens ignored); absent or empty ⇒ no filter. */
function parseConfidence(params: URLSearchParams): ConfidenceFilterValue[] | undefined {
  const raw = params.get('conf');
  if (!raw) return undefined;
  const values = raw
    .split(',')
    .map((s) => s.trim())
    .map((s): ConfidenceFilterValue | null =>
      s === CONFIDENCE_UNRATED
        ? CONFIDENCE_UNRATED
        : (CONFIDENCE_LEVELS as readonly number[]).includes(Number(s))
          ? (Number(s) as ConfidenceFilterValue)
          : null,
    )
    .filter((v): v is ConfidenceFilterValue => v !== null);
  const sorted = sortConfidence(values);
  return sorted.length ? sorted : undefined;
}

/**
 * Build a {@link TradesQuery} from the URL's search params. The shape is kept
 * identical to what {@link queryToSearchParams} produces so the React Query key
 * matches between the list/calendar pages and the detail page — that cache hit is
 * what makes Back and prev/next instant.
 */
export function searchParamsToQuery(params: URLSearchParams): TradesQuery {
  const accountIds = parseAccountIds(params);
  const symbolRoot = params.get('symbol') ?? '';
  const contractSymbol = params.get('contract') ?? '';
  const confidence = parseConfidence(params);
  const strategyRaw = params.get('strategy') ?? '';
  const missingStrategyTag = strategyRaw === 'missing';
  const strategyTagIds =
    !missingStrategyTag && strategyRaw
      ? strategyRaw.split(',').map((s) => s.trim()).filter(Boolean).sort()
      : undefined;
  const dateField = params.get('dateField') === 'closed' ? ('closed' as const) : undefined;
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const sortBy = (params.get('sort') as SortKey | null) ?? DEFAULT_SORT;
  const sortDir: 'asc' | 'desc' = params.get('dir') === 'asc' ? 'asc' : DEFAULT_DIR;

  return {
    ...(accountIds ? { accountIds } : {}),
    ...(symbolRoot ? { symbolRoot } : {}),
    ...(contractSymbol ? { contractSymbol } : {}),
    ...(confidence ? { confidence } : {}),
    ...(missingStrategyTag ? { missingStrategyTag: true } : {}),
    ...(strategyTagIds?.length ? { strategyTagIds } : {}),
    ...(dateField ? { dateField } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    sortBy,
    sortDir,
  };
}

/**
 * Serialize a {@link TradesQuery} back to URL search params. Empty filters and the
 * default sort/dir are omitted to keep the URL clean; {@link searchParamsToQuery}
 * restores the same defaults on read. Account ids are written sorted as `accounts`
 * (the legacy single `accountId` is normalized into the same param).
 */
export function queryToSearchParams(query: TradesQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.accountIds?.length) params.set('accounts', [...query.accountIds].sort().join(','));
  else if (query.accountIds) params.set('accounts', ACCOUNTS_NONE); // defined but empty ⇒ explicit none
  else if (query.accountId) params.set('accounts', query.accountId);
  if (query.symbolRoot) params.set('symbol', query.symbolRoot);
  if (query.contractSymbol) params.set('contract', query.contractSymbol);
  if (query.confidence?.length) params.set('conf', sortConfidence(query.confidence).join(','));
  if (query.missingStrategyTag) params.set('strategy', 'missing');
  else if (query.strategyTagIds?.length) params.set('strategy', [...query.strategyTagIds].sort().join(','));
  if (query.dateField === 'closed') params.set('dateField', 'closed');
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.sortBy && query.sortBy !== DEFAULT_SORT) params.set('sort', query.sortBy);
  if (query.sortDir && query.sortDir !== DEFAULT_DIR) params.set('dir', query.sortDir);
  return params;
}
