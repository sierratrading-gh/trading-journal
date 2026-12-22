import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { groupTradesByDecision, type TradesQuery } from '@trading-journal/shared';
import { api } from '../api/client';
import { useTags, useTrades, useUsedInstruments } from '../hooks/queries';
import { useSettings } from '../state/SettingsContext';
import { useToast } from '../state/ToastContext';
import { SelectMenu } from '../components/SelectMenu';
import { ConfidenceFilter } from '../components/ConfidenceFilter';
import { TradesTable } from '../components/TradesTable';
import { ManualTradeModal } from '../components/ManualTradeModal';
import { DecisionTradesTable } from '../components/DecisionTradesTable';
import { BulkRiskModal } from '../components/BulkRiskModal';
import { Pagination } from '../components/Pagination';
import { EmptyState, ErrorState, LoadingState } from '../components/states';
import { sortTags } from '../utils/tagGroups';
import { queryToSearchParams, searchParamsToQuery, type SortKey } from './tradesQuery';

/** Selectable page sizes (issue: long lists). 50 is the default — omitted from the URL. */
const PAGE_SIZES = [25, 50, 100, 250, 500, 1000];
const DEFAULT_PAGE_SIZE = 50;

export function TradesPage(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const { settings } = useSettings();
  const [searchParams, setSearchParams] = useSearchParams();

  // Filters live in the URL so the view is restored on Back and is shareable.
  const query = searchParamsToQuery(searchParams);
  const symbolRoot = query.symbolRoot ?? '';
  const sortBy = query.sortBy ?? 'openedAtUtc';
  const sortDir = query.sortDir ?? 'desc';
  const strategyFilterValue = query.missingStrategyTag
    ? 'missing'
    : (query.strategyTagIds?.[0] ?? '');

  // Account selection: undefined ⇒ all accounts (default), [] ⇒ explicit "none" (show
  // nothing), [ids] ⇒ that subset. The "none" case lets the user clear the picker and
  // tick a single account, instead of un-ticking the other 35.
  const noneSelected = Array.isArray(query.accountIds) && query.accountIds.length === 0;

  // Only symbols that actually appear in the trade data — not every seeded future.
  const instruments = useUsedInstruments();
  const tagsQuery = useTags();
  const strategyTags = useMemo(
    () => sortTags((tagsQuery.data ?? []).filter((tg) => tg.type === 'strategy')),
    [tagsQuery.data],
  );
  const trades = useTrades(query, !noneSelected);

  // Grouped ("by decision") view is a pure client-side presentation over the same
  // cached list — one row per copy-fleet decision, expandable into members.
  const grouped = searchParams.get('view') === 'decisions';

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

  // Row selection & keyboard focus for bulk SL/TP & bulk Strategy tagging (flat view).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const lastClickedRef = useRef<string | null>(null);
  const [bulkRiskOpen, setBulkRiskOpen] = useState(false);

  const selectedTrades = useMemo(
    () => all.filter((tr) => selectedIds.has(tr.id)),
    [all, selectedIds],
  );

  const toggleSelect = (id: string, shiftKey: boolean) => {
    setFocusedId(id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastClickedRef.current) {
        const ids = pageItems.map((x) => x.id);
        const a = ids.indexOf(lastClickedRef.current);
        const b = ids.indexOf(id);
        if (a !== -1 && b !== -1) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i += 1) next.add(ids[i]!);
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    lastClickedRef.current = id;
  };

  // Keyboard navigation for fast bulk selection in flat view:
  // j / ↓ = down, k / ↑ = up, Shift+j/k = sweep-select, Space / x = toggle, Enter = open, Esc = clear.
  useEffect(() => {
    if (grouped || bulkRiskOpen || pageItems.length === 0) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return;
        if (tag === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox') return;
      }

      const key = e.key;
      const lower = key.toLowerCase();
      const ids = pageItems.map((x) => x.id);
      const curIdx = focusedId ? ids.indexOf(focusedId) : -1;

      if (lower === 'j' || key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = curIdx === -1 ? 0 : Math.min(ids.length - 1, curIdx + 1);
        const nextId = ids[nextIdx]!;
        setFocusedId(nextId);
        if (e.shiftKey) {
          setSelectedIds((prev) => {
            const next = new Set(prev);
            if (curIdx !== -1) next.add(ids[curIdx]!);
            next.add(nextId);
            return next;
          });
          lastClickedRef.current = nextId;
        }
        return;
      }

      if (lower === 'k' || key === 'ArrowUp') {
        e.preventDefault();
        const nextIdx = curIdx === -1 ? ids.length - 1 : Math.max(0, curIdx - 1);
        const nextId = ids[nextIdx]!;
        setFocusedId(nextId);
        if (e.shiftKey) {
          setSelectedIds((prev) => {
            const next = new Set(prev);
            if (curIdx !== -1) next.add(ids[curIdx]!);
            next.add(nextId);
            return next;
          });
          lastClickedRef.current = nextId;
        }
        return;
      }

      if (key === ' ' && focusedId && ids.includes(focusedId)) {
        e.preventDefault();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(focusedId)) next.delete(focusedId);
          else next.add(focusedId);
          return next;
        });
        lastClickedRef.current = focusedId;
        return;
      }

      if (key === 'Enter' && focusedId && ids.includes(focusedId)) {
        // Don't hijack Enter if user explicitly focused a button/link.
        if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return;
        e.preventDefault();
        navigate({ pathname: `/trades/${focusedId}`, search: searchParams.toString() });
        return;
      }

      if (key === 'Escape') {
        if (focusedId) setFocusedId(null);
        else if (selectedIds.size > 0) setSelectedIds(new Set());
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [grouped, bulkRiskOpen, pageItems, focusedId, selectedIds.size, navigate, searchParams]);

  const toggleAllOnPage = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of pageItems) {
        if (checked) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  };

  const bulkStrategyMutation = useMutation({
    mutationFn: (strategyTagId: string) =>
      api.bulkSetStrategyTag({
        tradeIds: [...selectedIds],
        strategyTagId,
        replaceStrategy: true,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['cockpitSession'] });
      setSelectedIds(new Set());
      push('success', t('trades.bulk.strategyApplied', { count: res.updatedCount }));
    },
    onError: () => push('error', t('common.error')),
  });

  const missingSetupCount = useMemo(
    () =>
      all.filter(
        (tr) => tr.status === 'closed' && !(tr.tags ?? []).some((tg) => tg.type === 'strategy'),
      ).length,
    [all],
  );

  const setQuery = (patch: Partial<TradesQuery>) => {
    const next = queryToSearchParams({ ...query, ...patch });
    if (pageSize !== DEFAULT_PAGE_SIZE) next.set('pageSize', String(pageSize));
    setSearchParams(next, { replace: true });
    setSelectedIds(new Set());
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
    next.delete('page');
    setSearchParams(next, { replace: true });
  };
  const setGrouped = (on: boolean) => {
    const next = new URLSearchParams(searchParams);
    if (on) next.set('view', 'decisions');
    else next.delete('view');
    next.delete('page');
    setSearchParams(next, { replace: true });
    setSelectedIds(new Set());
  };

  const toggleSort = (key?: SortKey) => {
    if (!key) return;
    if (key === sortBy) setQuery({ sortDir: sortDir === 'asc' ? 'desc' : 'asc' });
    else setQuery({ sortBy: key, sortDir: 'desc' });
  };

  // Carry the active filters onto the detail URL so it can offer prev/next.
  const search = searchParams.toString();
  const openTrade = (id: string) => navigate({ pathname: `/trades/${id}`, search });

  const [manualOpen, setManualOpen] = useState(false);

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
        <span className="spacer" style={{ flex: 1 }} />
        <button type="button" className="btn btn-sm btn-primary" onClick={() => setManualOpen(true)}>
          {t('manualTrade.addButton')}
        </button>
      </div>
      <ManualTradeModal open={manualOpen} onClose={() => setManualOpen(false)} />

      {settings.cockpit.requireStrategyTag && missingSetupCount > 0 && !query.missingStrategyTag && (
        <div
          className="card"
          style={{
            marginBottom: '12px',
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            borderColor: 'var(--color-warning)',
            background: 'color-mix(in srgb, var(--color-warning) 10%, var(--color-surface))',
          }}
        >
          <span className="badge badge-warning">!</span>
          <span>{t('mandatorySetup.tradesBanner', { count: missingSetupCount })}</span>
          <span className="spacer" />
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setQuery({ missingStrategyTag: true, strategyTagIds: undefined })}
          >
            {t('mandatorySetup.filterMissingBtn')}
          </button>
        </div>
      )}

      <div className="toolbar" data-tour="trades-toolbar">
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
          <label>{t('trades.filters.setup')}</label>
          <SelectMenu
            value={strategyFilterValue}
            ariaLabel={t('trades.filters.setup')}
            onChange={(v) => {
              if (v === 'missing') setQuery({ missingStrategyTag: true, strategyTagIds: undefined });
              else if (v) setQuery({ missingStrategyTag: false, strategyTagIds: [v] });
              else setQuery({ missingStrategyTag: false, strategyTagIds: undefined });
            }}
            options={[
              { value: '', label: t('trades.filters.allSetups') },
              { value: 'missing', label: t('trades.filters.missingSetup') },
              ...strategyTags.map((tg) => ({ value: tg.id, label: tg.name })),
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

      {!grouped && selectedTrades.length > 0 && (
        <div
          className="card"
          style={{
            marginBottom: '12px',
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            position: 'sticky',
            top: '8px',
            zIndex: 40,
            borderColor: 'var(--color-primary)',
          }}
        >
          <strong>{t('trades.bulk.selectedCount', { count: selectedTrades.length })}</strong>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => setBulkRiskOpen(true)}
          >
            {t('trades.bulk.editSlTp')}
          </button>
          {strategyTags.length > 0 && (
            <select
              className="input"
              style={{ width: 'auto', minWidth: '170px' }}
              value=""
              disabled={bulkStrategyMutation.isPending}
              aria-label={t('trades.bulk.assignStrategy')}
              onChange={(e) => {
                if (e.target.value) bulkStrategyMutation.mutate(e.target.value);
              }}
            >
              <option value="" disabled>
                {t('trades.bulk.assignStrategy')}
              </option>
              {strategyTags.map((tg) => (
                <option key={tg.id} value={tg.id}>
                  {tg.name}
                </option>
              ))}
            </select>
          )}
          <span className="spacer" />
          <span className="subtle" style={{ fontSize: '0.78rem' }}>
            {t('trades.bulk.kbdHint')}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setSelectedIds(new Set());
              setFocusedId(null);
            }}
          >
            {t('trades.bulk.clear')}
          </button>
        </div>
      )}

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
                selectedIds={selectedIds}
                focusedId={focusedId}
                onToggleSelect={toggleSelect}
                onToggleAll={toggleAllOnPage}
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

      {bulkRiskOpen && selectedTrades.length > 0 && (
        <BulkRiskModal
          trades={selectedTrades}
          onClose={() => setBulkRiskOpen(false)}
          onApplied={() => setSelectedIds(new Set())}
        />
      )}
    </div>
  );
}
