import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { groupTradesByDecision, type TradesQuery } from '@trading-journal/shared';
import { useAccounts, useTrades, useUsedInstruments } from '../hooks/queries';
import { AccountMultiSelect } from '../components/AccountMultiSelect';
import { SelectMenu } from '../components/SelectMenu';
import { ConfidenceFilter } from '../components/ConfidenceFilter';
import { TradesTable } from '../components/TradesTable';
import { DecisionTradesTable } from '../components/DecisionTradesTable';
import { Pagination } from '../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { queryToSearchParams, searchParamsToQuery, type SortKey } from './tradesQuery';

/** Selectable page sizes (issue: long lists). 50 is the default — omitted from the URL. */
const PAGE_SIZES = [25, 50, 100, 250, 500, 1000];
const DEFAULT_PAGE_SIZE = 50;

export function TradesPage(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // Filters live in the URL so the view is restored on Back and is shareable.
  const query = searchParamsToQuery(searchParams);
  const symbolRoot = query.symbolRoot ?? '';
  const sortBy = query.sortBy ?? 'openedAtUtc';
  const sortDir = query.sortDir ?? 'desc';

  // Account selection: undefined ⇒ all accounts (default), [] ⇒ explicit "none" (show
  // nothing), [ids] ⇒ that subset. The "none" case lets the user clear the picker and
  // tick a single account, instead of un-ticking the other 35.
  const noneSelected = Array.isArray(query.accountIds) && query.accountIds.length === 0;

  const accounts = useAccounts();
  // Only symbols that actually appear in the trade data — not every seeded future.
  const instruments = useUsedInstruments();
  const trades = useTrades(query, !noneSelected);

  const allIds = (accounts.data ?? []).map((a) => a.id);
  const effectiveSelected = query.accountIds === undefined ? allIds : query.accountIds;

  // Grouped ("by decision") view is a pure client-side presentation over the same
  // cached list — one row per copy-fleet decision, expandable into members. Like the
  // filters it lives in the URL (`view=decisions`), and it is NOT part of the query key.
  const grouped = searchParams.get('view') === 'decisions';

  // Pagination lives in the URL alongside the filters, but is NOT part of the trades
  // React Query key (searchParamsToQuery ignores page/pageSize), so the detail page
  // still reuses the same cached list for prev/next. Sorting/filtering happen
  // server-side; paging is a pure client-side slice over the cached result — over
  // decisions when grouped (a decision never splits across a page boundary).
  const pageSizeParam = Number(searchParams.get('pageSize'));
  const pageSize = PAGE_SIZES.includes(pageSizeParam) ? pageSizeParam : DEFAULT_PAGE_SIZE;
  const all = trades.data ?? [];
  const groups = useMemo(() => (grouped ? groupTradesByDecision(all) : []), [grouped, all]);
  const total = grouped ? groups.length : all.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, Math.floor(Number(searchParams.get('page')) || 1)), pageCount);
  const pageStart = (page - 1) * pageSize;
  const pageItems = all.slice(pageStart, pageStart + pageSize);
  const pageGroups = groups.slice(pageStart, pageStart + pageSize);

  // `replace` keeps each filter tweak from stacking a history entry; opening a
  // trade (below) pushes — so Back from a trade returns to this filtered view. A
  // filter/sort change rebuilds the URL from the query alone, so it preserves a
  // non-default page size and drops to page 1 (the old page may not exist anymore).
  const setQuery = (patch: Partial<TradesQuery>) => {
    const next = queryToSearchParams({ ...query, ...patch });
    if (pageSize !== DEFAULT_PAGE_SIZE) next.set('pageSize', String(pageSize));
    setSearchParams(next, { replace: true });
  };
  const setPage = (p: number) => {
    const next = new URLSearchParams(searchParams);
    if (p <= 1) next.delete('page');
    else next.set('page', String(p));
    setSearchParams(next, { replace: true });
  };
  const setPageSize = (s: number) => {
    const next = new URLSearchParams(searchParams);
    if (s === DEFAULT_PAGE_SIZE) next.delete('pageSize');
    else next.set('pageSize', String(s));
    next.delete('page'); // resizing lands the user back on the first page
    setSearchParams(next, { replace: true });
  };
  const setGrouped = (on: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (on) next.set('view', 'decisions');
    else next.delete('view');
    next.delete('page'); // the page count changes with the row unit
    setSearchParams(next, { replace: true });
  };

  const toggleSort = (key?: SortKey) => {
    if (!key) return;
    if (key === sortBy) setQuery({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
    else setQuery({ sortBy: key, sortDir: 'desc' });
  };

  // Carry the active filters onto the detail URL so it can offer prev/next.
  const search = searchParams.toString();
  const openTrade = (id: string) => navigate({ pathname: `/trades/${id}`, search });

  return (
    <div>
      <div className="page-header">
        <h1>{t('trades.title')}</h1>
        {!noneSelected && trades.data && (
          <span className="muted">
            {grouped
              ? t('trades.decisionCount', { count: groups.length })
              : t('trades.count', { count: trades.data.length })}
          </span>
        )}
      </div>

      <div className="toolbar" data-tour="trades-toolbar">
        <div className="field">
          <label>{t('trades.filters.account')}</label>
          <AccountMultiSelect
            accounts={accounts.data ?? []}
            selected={effectiveSelected}
            onChange={(ids) => {
              // All selected ⇒ clear the filter (absent param = "all", URL stays clean);
              // none selected ⇒ explicit empty filter (show nothing), so picking a single
              // account is one tick away rather than 35 un-ticks.
              const allSelected = allIds.length > 0 && ids.length >= allIds.length;
              setQuery({ accountIds: allSelected ? undefined : ids });
            }}
            emptyLabel={t('trades.filters.allAccounts')}
          />
        </div>
        <div className="field">
          <label>{t('trades.filters.symbol')}</label>
          <SelectMenu
            value={symbolRoot}
            ariaLabel={t('trades.filters.symbol')}
            onChange={(v) => setQuery({ symbolRoot: v || undefined })}
            options={[
              { value: '', label: t('trades.filters.allSymbols') },
              ...(instruments.data?.map((i) => ({ value: i.symbolRoot, label: i.symbolRoot })) ?? []),
            ]}
          />
        </div>
        <div className="field">
          <label>{t('trades.filters.confidence')}</label>
          <ConfidenceFilter
            selected={query.confidence ?? []}
            onChange={(next) => setQuery({ confidence: next.length ? next : undefined })}
          />
        </div>
        <div className="field" data-tour="trades-view-toggle">
          <label>{t('trades.view.label')}</label>
          <div className="segmented">
            <button className={!grouped ? 'active' : ''} onClick={() => setGrouped(false)}>
              {t('trades.view.flat')}
            </button>
            <button className={grouped ? 'active' : ''} onClick={() => setGrouped(true)}>
              {t('trades.view.grouped')}
            </button>
          </div>
        </div>
      </div>

      <div className="card" data-tour={!trades.isLoading && !trades.isError ? 'trades-content' : undefined}>
        {noneSelected ? (
          <EmptyState message={t('filters.noneSelectedResults')} />
        ) : trades.isLoading ? (
          <LoadingState />
        ) : trades.isError ? (
          <ErrorState onRetry={() => void trades.refetch()} />
        ) : !trades.data || trades.data.length === 0 ? (
          <div data-tour="trades-empty">
            <EmptyState message={t('trades.empty')} />
          </div>
        ) : (
          <>
            {grouped ? (
              <DecisionTradesTable groups={pageGroups} onOpen={openTrade} />
            ) : (
              <TradesTable
                trades={pageItems}
                sortBy={sortBy}
                sortDir={sortDir}
                onToggleSort={toggleSort}
                onOpen={openTrade}
              />
            )}
            <Pagination
              page={page}
              pageCount={pageCount}
              pageSize={pageSize}
              total={total}
              pageSizes={PAGE_SIZES}
              onPage={setPage}
              onPageSize={setPageSize}
            />
          </>
        )}
      </div>
    </div>
  );
}
