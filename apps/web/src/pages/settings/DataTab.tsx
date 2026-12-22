import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type ImportBatchDto,
  type ImportStatus,
  type MarketDataFileDto,
  type MarketDataFileSort,
  type MarketDataStatus,
} from '@trading-journal/shared';
import { api, ApiRequestError } from '../../api/client';
import {
  useDayTypeStatus,
  useEconCalendarStatus,
  useImports,
  useMarketDataCoverage,
  useMarketDataFiles,
} from '../../hooks/queries';
import { useFormat } from '../../hooks/useFormat';
import { useToast } from '../../state/ToastContext';
import { ImportWizard } from '../../components/ImportWizard';
import { Dash } from '../../components/values';
import { EmptyState, ErrorState, LoadingState } from '../../components/states';
import { cx } from '../../utils/cx';
import styles from './DataTab.module.css';
import { InfoTip } from '../../components/InfoTip';
import { ProvidersConfigSection } from './ProvidersConfigSection';

export function DataTab(): JSX.Element {
  return (
    <div className="stack">
      <ProvidersConfigSection />
      <MissingDataBanner />
      <EconCalendarSection />
      <DayTypeSection />
      <ImportsSection />
      <CustomMarketDataCsvSection />
      <BackupExportSection />
      <MarketDataFilesSection />
    </div>
  );
}

function CustomMarketDataCsvSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const { push } = useToast();
  const queryClient = useQueryClient();

  const [contractSymbol, setContractSymbol] = useState('');
  const [resolution, setResolution] = useState<'1s' | '5s' | '1m'>('1m');
  const [sourceTimezone, setSourceTimezone] = useState('UTC');
  const [force, setForce] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const handleUpload = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!file || !contractSymbol.trim()) return;
    setBusy(true);
    try {
      const res = await api.uploadMarketDataCsv(file, {
        contractSymbol: contractSymbol.trim().toUpperCase(),
        resolution,
        sourceTimezone: sourceTimezone.trim() || 'UTC',
        force,
      });
      await queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      await queryClient.invalidateQueries({ queryKey: ['marketDataCoverage'] });
      push(
        'success',
        t('settings.marketDataCsv.uploaded', {
          bars: res.totalBars,
          days: res.tradingDays.length,
          symbol: res.contractSymbol,
        }),
      );
      setFile(null);
    } catch (err) {
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.marketDataCsv.title')}</h2>
      </div>
      <form className="card-body stack" onSubmit={(e) => void handleUpload(e)}>
        <p className="subtle">{t('settings.marketDataCsv.subtitle')}</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px' }}>
          <div className="field">
            <label htmlFor="md-csv-sym">{t('settings.marketDataCsv.symbol')}</label>
            <input
              id="md-csv-sym"
              className="input"
              value={contractSymbol}
              onChange={(e) => setContractSymbol(e.target.value)}
              placeholder="MESM6 / AAPL"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="md-csv-res">{t('settings.marketDataCsv.resolution')}</label>
            <select
              id="md-csv-res"
              className="input"
              value={resolution}
              onChange={(e) => setResolution(e.target.value as '1s' | '5s' | '1m')}
            >
              <option value="1m">1m</option>
              <option value="5s">5s</option>
              <option value="1s">1s</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="md-csv-tz">{t('settings.marketDataCsv.timezone')}</label>
            <input
              id="md-csv-tz"
              className="input"
              value={sourceTimezone}
              onChange={(e) => setSourceTimezone(e.target.value)}
              placeholder="UTC"
            />
          </div>
          <div className="field">
            <label htmlFor="md-csv-file">{t('settings.marketDataCsv.file')}</label>
            <input
              id="md-csv-file"
              type="file"
              accept=".csv,.tsv,.txt"
              className="input"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
        </div>
        <div className="row" style={{ gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="row" style={{ gap: '6px', alignItems: 'center', fontSize: '0.84rem' }}>
            <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
            <span>{t('settings.marketDataCsv.force')}</span>
          </label>
          <span className="spacer" />
          <button
            type="submit"
            className="btn btn-sm btn-primary"
            disabled={busy || !file || !contractSymbol.trim()}
          >
            {busy ? t('common.loading') : t('settings.marketDataCsv.uploadButton')}
          </button>
        </div>
      </form>
    </div>
  );
}

function BackupExportSection(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.backup.title')}</h2>
        <span className="spacer" />
        <a
          className="btn btn-sm btn-primary"
          href="/api/settings/export/json"
          download
        >
          {t('settings.backup.downloadJson')}
        </a>
      </div>
      <div className="card-body">
        <p className="subtle">{t('settings.backup.subtitle')}</p>
      </div>
    </div>
  );
}

/**
 * Economic calendar (§4.3): a free FinancialJuice feed pulled via an anonymous token
 * (no subscription, no login). Refreshes nightly on its own; this card shows the last
 * sync's health and offers a manual refresh.
 */
function EconCalendarSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const status = useEconCalendarStatus();

  const sync = useMutation({
    mutationFn: () => api.syncEconCalendar(),
    onSuccess: (res) => {
      if (res.ok) push('success', t('settings.econCalendar.synced', { count: res.eventCount }));
      else push('error', t('settings.econCalendar.syncFailed', { reason: res.reason ?? '' }));
      void queryClient.invalidateQueries({ queryKey: ['econCalendarStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['upcomingEconEvents'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const s = status.data;
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.econCalendar.title')} <InfoTip k="info.settings.econCalendar" /></h2>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => sync.mutate()} disabled={sync.isPending}>
          {sync.isPending ? t('settings.econCalendar.syncing') : t('settings.econCalendar.syncNow')}
        </button>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.econCalendar.subtitle')}</p>
        <div className="row">
          {s?.lastSyncedAt ? (
            <>
              <span className={`badge ${s.ok ? 'badge-success' : 'badge-danger'}`}>
                {s.ok
                  ? t('settings.econCalendar.eventCount', { count: s.eventCount })
                  : t('settings.econCalendar.failed')}
              </span>
              <span className="subtle">
                {t('settings.econCalendar.lastSynced', { when: f.dateTime(s.lastSyncedAt) })}
              </span>
              {!s.ok && s.reason && (
                <span className="subtle cell-note" title={s.reason}>
                  {s.reason}
                </span>
              )}
            </>
          ) : (
            <span className="badge badge-status">{t('settings.econCalendar.neverSynced')}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Day-type classification (§4.3): each ET trading day stamped {trend/range/chop, vol
 * regime, gap, econ flags} from its RTH-session 1s bars. Recomputed nightly; this card
 * shows how many days are classified and offers a manual full backfill.
 */
function DayTypeSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const status = useDayTypeStatus();

  const backfill = useMutation({
    mutationFn: () => api.backfillDayTypes(),
    onSuccess: (res) => {
      push('success', t('settings.dayType.done', { count: res.computed }));
      void queryClient.invalidateQueries({ queryKey: ['dayTypeStatus'] });
      void queryClient.invalidateQueries({ queryKey: ['analyticsBreakdown'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const s = status.data;
  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.dayType.title')} <InfoTip k="info.settings.dayType" /></h2>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => backfill.mutate()} disabled={backfill.isPending}>
          {backfill.isPending ? t('settings.dayType.recomputing') : t('settings.dayType.recompute')}
        </button>
      </div>
      <div className="card-body stack">
        <p className="subtle">{t('settings.dayType.subtitle')}</p>
        <div className="row">
          {s && s.count > 0 ? (
            <>
              <span className="badge badge-success">{t('settings.dayType.dayCount', { count: s.count })}</span>
              {s.latestDate && <span className="subtle">{t('settings.dayType.latest', { date: s.latestDate })}</span>}
            </>
          ) : (
            <span className="badge badge-status">{t('settings.dayType.none')}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Trade-centric "missing data" banner: whenever imported trades fall in sessions with
 * no ready chart bars, shows the count and a one-click re-sync that queues demand and
 * notifies connected market-data providers.
 */
function MissingDataBanner(): JSX.Element | null {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const coverage = useMarketDataCoverage(true);
  const uncovered = coverage.data?.uncoveredTrades ?? 0;

  const sync = useMutation({
    mutationFn: () => api.syncMissingMarketData(),
    onSuccess: (res) => {
      push('info', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      void queryClient.invalidateQueries({ queryKey: ['marketDataCoverage'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  if (uncovered === 0) return null;

  return (
    <div className={cx('card', styles.mdMissingBanner)}>
      <div className="card-body row">
        <div className="stack" style={{ gap: 2 }}>
          <strong>{t('marketData.missingBanner', { count: uncovered })}</strong>
          <span className="subtle">{t('marketData.missingBannerHint')}</span>
        </div>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => sync.mutate()} disabled={sync.isPending}>
          {sync.isPending ? t('marketData.resyncing') : t('marketData.resync')}
        </button>
      </div>
    </div>
  );
}

const MD_STATUS_BADGE: Record<MarketDataStatus, string> = {
  ready: 'badge-success',
  failed: 'badge-danger',
  pending: 'badge-warning',
  gap: 'badge-warning',
};

const MD_COLUMNS: Array<{ key: string; labelKey: string; sort?: MarketDataFileSort; num?: boolean }> = [
  { key: 'contract', labelKey: 'marketData.col.contract', sort: 'contractSymbol' },
  { key: 'date', labelKey: 'marketData.col.date', sort: 'tradingDate' },
  { key: 'provider', labelKey: 'marketData.col.provider' },
  { key: 'status', labelKey: 'marketData.col.status', sort: 'status' },
  { key: 'rows', labelKey: 'marketData.col.rows', sort: 'rowCount', num: true },
  { key: 'size', labelKey: 'marketData.col.size', num: true },
  { key: 'fetched', labelKey: 'marketData.col.fetched', sort: 'fetchedAt' },
];

const MD_PAGE_SIZES = [25, 50, 100];

function MarketDataFilesSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<MarketDataFileSort>('tradingDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const files = useMarketDataFiles({ page, pageSize, sortBy, sortDir });
  const total = files.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  // The server clamps the page to the available range (e.g. after deleting the
  // last row of the last page); reflect that back once real data lands. Gate on
  // !isPlaceholderData so an in-flight page change isn't reverted by stale data.
  useEffect(() => {
    if (files.data && !files.isPlaceholderData && files.data.page !== page) {
      setPage(files.data.page);
    }
  }, [files.data, files.isPlaceholderData, page]);

  const toggleSort = (key?: MarketDataFileSort) => {
    if (!key) return;
    if (key === sortBy) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(key);
      // Text columns read better ascending; dates/counts default to most-recent/highest.
      setSortDir(key === 'contractSymbol' ? 'asc' : 'desc');
    }
    setPage(1);
  };

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteMarketDataFile(id),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      // A trade's chart availability depends on these files — refresh the list too.
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const confirmRemove = (file: MarketDataFileDto) => {
    if (window.confirm(t('marketData.confirmDelete', { contract: file.contractSymbol, date: file.tradingDate })))
      remove.mutate(file.id);
  };

  const removeAll = useMutation({
    mutationFn: () => api.deleteAllMarketDataFiles(),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  // Re-fetch forces a fresh full-session download. It returns immediately and the
  // row goes pending; the list polls (above) until it flips ready, then trades'
  // chart availability may change, so invalidate trades too.
  const refetch = useMutation({
    mutationFn: (id: string) => api.refetchMarketDataFile(id),
    onSuccess: (res) => {
      push('info', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const refetchAll = useMutation({
    mutationFn: () => api.refetchAllMarketData(),
    onSuccess: (res) => {
      push('info', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['marketDataFiles'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const confirmRemoveAll = () => {
    if (window.confirm(t('marketData.confirmDeleteAll', { total }))) removeAll.mutate();
  };

  const items = files.data?.items ?? [];

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('settings.marketDataFiles.title')} <InfoTip k="info.settings.marketDataFiles" /></h2>
        {total > 0 && <span className="muted">{t('marketData.fileCount', { count: total })}</span>}
        {total > 0 && (
          <>
            <span className="spacer" />
            <button className="btn btn-sm" onClick={() => refetchAll.mutate()} disabled={refetchAll.isPending}>
              {t('actions.refetchAll')}
            </button>
            <button className="btn btn-sm btn-danger" onClick={confirmRemoveAll} disabled={removeAll.isPending}>
              {t('actions.deleteAll')}
            </button>
          </>
        )}
      </div>
      <div className="card-body stack">
        {files.isLoading ? (
          <LoadingState />
        ) : files.isError ? (
          <ErrorState onRetry={() => void files.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState message={t('settings.marketDataFiles.empty')} />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    {MD_COLUMNS.map((c) => (
                      <th
                        key={c.key}
                        className={`${c.num ? 'num' : ''} ${c.sort ? 'sortable' : ''}`.trim()}
                        onClick={() => toggleSort(c.sort)}
                      >
                        {t(c.labelKey)}
                        {c.sort === sortBy ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                      </th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {items.map((file) => (
                    <tr key={file.id}>
                      <td>{file.contractSymbol}</td>
                      <td>{file.tradingDate}</td>
                      <td>
                        <span className="badge badge-status">{file.provider}</span>{' '}
                        <span className="subtle">{file.resolution}</span>
                        {file.provisional && (
                          <>
                            {' '}
                            <span className="badge badge-warning">{t('marketData.provisional')}</span>
                          </>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${MD_STATUS_BADGE[file.status]}`}>
                          {t(`marketData.status.${file.status}`)}
                        </span>
                        {file.error && (
                          <div className="subtle cell-note" title={file.error}>
                            {file.error}
                          </div>
                        )}
                      </td>
                      <td className="num">{file.rowCount !== null ? f.number(file.rowCount, 0) : <Dash />}</td>
                      <td className="num">{file.sizeBytes !== null ? f.fileSize(file.sizeBytes) : <Dash />}</td>
                      <td>{file.fetchedAt ? f.dateTime(file.fetchedAt) : <Dash />}</td>
                      <td>
                        <button
                          className="btn btn-sm"
                          onClick={() => refetch.mutate(file.id)}
                          disabled={refetch.isPending || file.status === 'pending'}
                        >
                          {t('actions.refetchRow')}
                        </button>{' '}
                        <button
                          className="btn btn-sm btn-danger"
                          onClick={() => confirmRemove(file)}
                          disabled={remove.isPending}
                        >
                          {t('actions.delete')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <label className="row">
                <span className="subtle">{t('marketData.pageSize')}</span>
                <select
                  className="input"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                >
                  {MD_PAGE_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <span className="spacer" />
              <span className="subtle">
                {t('marketData.pageOf', { page: files.data?.page ?? page, pages: totalPages })}
              </span>
              <button className="btn btn-sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                {t('pagination.prev')}
              </button>
              <button
                className="btn btn-sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                {t('pagination.next')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const STATUS_BADGE: Record<ImportStatus, string> = {
  ready: 'badge-success',
  failed: 'badge-danger',
  processing: 'badge-warning',
  pending: 'badge-warning',
};

const IMPORT_PAGE_SIZES = [10, 25, 50, 100] as const;
type ImportSourceFilter = 'all' | 'csv' | 'live';

function isLiveBatch(b: ImportBatchDto): boolean {
  return b.source.endsWith('_live') || b.originalFilename.startsWith('live:');
}

function ImportsSection(): JSX.Element {
  const { t } = useTranslation();
  const f = useFormat();
  const queryClient = useQueryClient();
  const { push } = useToast();
  const imports = useImports();
  const [filter, setFilter] = useState<ImportSourceFilter>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(10);

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteImport(id),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['imports'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const confirmRemove = (batch: ImportBatchDto) => {
    if (window.confirm(t('imports.confirmDelete'))) remove.mutate(batch.id);
  };

  const removeAll = useMutation({
    mutationFn: () => api.deleteAllImports(),
    onSuccess: (res) => {
      push('success', f.message(res.message));
      void queryClient.invalidateQueries({ queryKey: ['imports'] });
      void queryClient.invalidateQueries({ queryKey: ['trades'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
    },
    onError: (err) =>
      push('error', err instanceof ApiRequestError ? f.message(err.payload) : t('common.error')),
  });

  const all = imports.data ?? [];
  const total = all.length;
  const filtered =
    filter === 'all'
      ? all
      : filter === 'live'
        ? all.filter(isLiveBatch)
        : all.filter((b) => !isLiveBatch(b));
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const confirmRemoveAll = () => {
    if (window.confirm(t('imports.confirmDeleteAll', { total }))) removeAll.mutate();
  };

  return (
    <div className="card">
      <div className="card-header">
        <h2>{t('imports.title')} <InfoTip k="info.settings.imports" /></h2>
        {total > 0 && <span className="muted">{t('imports.batchCount', { count: filtered.length })}</span>}
        {total > 0 && (
          <>
            <span className="spacer" />
            <div className="segmented">
              {(['all', 'csv', 'live'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={filter === k ? 'active' : ''}
                  onClick={() => {
                    setFilter(k);
                    setPage(1);
                  }}
                >
                  {t(`imports.filter.${k}`)}
                </button>
              ))}
            </div>
            <button className="btn btn-sm btn-danger" onClick={confirmRemoveAll} disabled={removeAll.isPending}>
              {t('actions.deleteAll')}
            </button>
          </>
        )}
      </div>
      <div className="card-body stack">
        <ImportWizard />
        {all.length === 0 ? (
          <EmptyState message={t('imports.empty')} />
        ) : filtered.length === 0 ? (
          <EmptyState message={t('imports.emptyFiltered')} />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>{t('imports.col.file')}</th>
                    <th>{t('imports.col.importedAt')}</th>
                    <th className="num">{t('imports.col.rows')}</th>
                    <th>{t('imports.col.status')}</th>
                    <th>{t('imports.col.result')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((b) => (
                    <tr key={b.id}>
                      <td>
                        {b.originalFilename}
                        {b.fileSizeBytes !== null && (
                          <div className="subtle">{f.fileSize(b.fileSizeBytes)}</div>
                        )}
                      </td>
                      <td>{f.dateTime(b.importedAt)}</td>
                      <td className="num">{f.number(b.rowCount, 0)}</td>
                      <td>
                        <span className={`badge ${STATUS_BADGE[b.status]}`}>
                          {t(`import.status.${b.status}`)}
                        </span>
                        {b.job && (b.status === 'processing' || b.status === 'pending') && (
                          <div className="progress" style={{ marginTop: 4, width: 80 }}>
                            <div style={{ width: `${b.job.progress}%` }} />
                          </div>
                        )}
                      </td>
                      <td className="subtle">
                        {b.status === 'failed' && b.job?.error
                          ? f.message(b.job.error)
                          : b.resultMessage
                            ? f.message(b.resultMessage)
                            : ''}
                      </td>
                      <td>
                        <div className="row">
                          {b.hasArchive && (
                            <a className="btn btn-sm" href={api.importFileUrl(b.id)} download>
                              {t('imports.download')}
                            </a>
                          )}
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={() => confirmRemove(b)}
                            disabled={remove.isPending}
                          >
                            {t('actions.delete')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <label className="row">
                <span className="subtle">{t('marketData.pageSize')}</span>
                <select
                  className="input"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                >
                  {IMPORT_PAGE_SIZES.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <span className="spacer" />
              <span className="subtle">
                {t('marketData.pageOf', { page: safePage, pages: totalPages })}
              </span>
              <button
                className="btn btn-sm"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                {t('pagination.prev')}
              </button>
              <button
                className="btn btn-sm"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                {t('pagination.next')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
